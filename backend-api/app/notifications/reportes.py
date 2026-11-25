"""Reportes por correo: lo que cada rol necesita leer sin abrir el dashboard, con los datos en CSV adjunto.

  - Resumen diario (responsable, por empresa; APP_RESUMEN_DIARIO_HORA): estado de la flota, alertas de las
    últimas 24 h, unidades sin señal y mantenimiento (sensores por cambiar y próximos, con recomendación y
    contacto de posventa). Adjunto: alertas-24h.csv.
  - Reporte de confiabilidad (técnico, diario; APP_RESUMEN_TECNICO_HORA): confiabilidad por modelo de las
    últimas 24 h normalizada por unidad (contra el día anterior), hallazgos, vida útil por tipo de sensor,
    conectividad y ciberseguridad. Adjuntos: reporte por modelo, plan de reemplazos y alertas del día.
    Al técnico no le llegan alertas sueltas de sensores: esto es lo que lee, una vez al día.

Cada reporte va en texto y en HTML con la marca (correo_html.py); el HTML sale del mismo texto.

Las métricas son las mismas que muestra el dashboard (frontend-dashboard/src/lib/modelos.ts y
components/dashboard/VidaResumen.tsx): mantener sincronizadas.
"""

import asyncio
import logging
from collections import Counter
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

import asyncpg

from app import vida_util
from app.contracts import AlertEvent
from app.notifications import correo_html, policy
from app.security.auth import AuthService, Empresa

logger = logging.getLogger(__name__)

DIA = timedelta(days=1)
INTERVALO_S = 60

COMPONENTES: dict[str, str] = {
    "clima": "Aire acondicionado",
    "sanitario": "Sanitario",
    "iluminacion": "Iluminación",
    "cabina": "Ambiente de cabina",
    "seguridad": "Equipo de seguridad",
}
MODELOS = {"9800-4x2": "9800 4x2", "9800-6x2": "9800 6x2", "9800-dd": "9800 DD"}


def componente(tipo: str) -> str | None:
    """Componente de un código de alerta (espejo de lib/modelos.ts → componenteDe).

    El desgaste de un sensor (vida útil) y la falta de señal no son fallas del componente: no cuentan aquí.
    """
    for prefijo, c in (
        ("ac_", "clima"),
        ("wc_", "sanitario"),
        ("luz_", "iluminacion"),
        ("cabina_", "cabina"),
        ("extintor_", "seguridad"),
        ("salida_", "seguridad"),
    ):
        if tipo.startswith(prefijo):
            return c
    return None


def nombre_modelo(m: str | None) -> str:
    return MODELOS.get(m or "", m or "sin modelo")


def csv(filas: list[list[object]]) -> str:
    """CSV con escape de fórmulas (=, +, -, @ al inicio). El notifier lo adjunta como UTF-8 con BOM."""

    def celda(v: object) -> str:
        t = "" if v is None else str(v)
        if t[:1] in ("=", "+", "-", "@", "\t", "\r"):
            t = "'" + t
        return '"' + t.replace('"', '""') + '"'

    return "\r\n".join(",".join(celda(c) for c in f) for f in filas)


def _alerta(fila: dict) -> AlertEvent:
    return AlertEvent(
        **{k: fila[k] for k in ("bus_id", "seq", "tipo", "severidad", "mensaje", "valor", "creada_en")}
    )


def _fecha(iso: str | None) -> str:
    if not iso:
        return "sin fecha estimada"
    d = date.fromisoformat(iso)
    meses = ("ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic")
    return f"{d.day} {meses[d.month - 1]} {d.year}"


def _n(n: int, singular: str, plural: str) -> str:
    return f"{n} {singular if n == 1 else plural}"


def _pct(n: float) -> str:
    return f"{round(n * 100)} %"


@dataclass
class Reporte:
    asunto: str
    texto: str
    adjuntos: list[dict[str, str]] = field(default_factory=list)
    html: str | None = None

    def a_dict(self) -> dict[str, object]:
        d: dict[str, object] = {"asunto": self.asunto, "texto": self.texto, "adjuntos": self.adjuntos}
        if self.html:
            d["html"] = self.html
        return d


# ---------------------------------------------------------------- métricas


@dataclass
class MetricaModelo:
    modelo: str
    unidades: list[str]
    alertas: int
    por_unidad_dia: float
    previo: float | None
    afectadas: dict[str, set[str]]

    @property
    def peor(self) -> str | None:
        return max(self.afectadas, key=lambda c: len(self.afectadas[c]), default=None)


def metricas_por_modelo(
    modelos: dict[str, str], alertas: list[AlertEvent], ahora: datetime, dias: int
) -> list[MetricaModelo]:
    desde, desde_previo = ahora - dias * DIA, ahora - 2 * dias * DIA
    grupos: dict[str, list[str]] = {}
    for bus, m in modelos.items():
        grupos.setdefault(m, []).append(bus)
    out = []
    for m, buses in grupos.items():
        ids = set(buses)
        propias = [a for a in alertas if a.bus_id in ids and componente(a.tipo)]
        actuales = [a for a in propias if a.creada_en >= desde]
        previas = [a for a in propias if desde_previo <= a.creada_en < desde]
        afectadas: dict[str, set[str]] = {}
        for a in actuales:
            afectadas.setdefault(componente(a.tipo), set()).add(a.bus_id)  # type: ignore[arg-type]
        out.append(
            MetricaModelo(
                modelo=m,
                unidades=sorted(buses),
                alertas=len(actuales),
                por_unidad_dia=len(actuales) / len(buses) / dias,
                previo=len(previas) / len(buses) / dias if previas else None,
                afectadas=afectadas,
            )
        )
    return sorted(out, key=lambda x: -x.por_unidad_dia)


def promedio(m: list[MetricaModelo]) -> float:
    n = sum(len(x.unidades) for x in m)
    return sum(x.por_unidad_dia * len(x.unidades) for x in m) / n if n else 0.0


def hallazgos(
    m: list[MetricaModelo],
    empresa_de: dict[str, str],
    vida: list[dict],
    sin_senal: int,
    bloqueados: int,
    dias: int,
) -> list[str]:
    """Mismas reglas que el Inicio del técnico, más si el problema aparece en todos los clientes o en uno."""
    out: list[str] = []
    if bloqueados:
        out.append(
            f"{bloqueados} mensajes rechazados en {'24 h' if dias == 1 else f'{dias} días'}: "
            "posible ataque o equipo mal configurado."
        )
    prom = promedio(m)
    for x in m:
        if len(m) > 1 and prom > 0 and x.por_unidad_dia >= prom * 1.5:
            out.append(
                f"{nombre_modelo(x.modelo)}: {x.por_unidad_dia / prom:.1f}× más alertas por unidad "
                "que el promedio."
            )
        for c, buses in x.afectadas.items():
            if len(buses) >= 2 and len(buses) / len(x.unidades) >= 0.5:
                clientes = {empresa_de.get(b) for b in buses} - {None}
                con_modelo = {empresa_de.get(b) for b in x.unidades} - {None}
                donde = (
                    "en todos los clientes con este modelo: apunta a producto"
                    if len(con_modelo) > 1 and clientes == con_modelo
                    else "en un solo cliente: revisar uso u operación"
                    if len(clientes) == 1 and len(con_modelo) > 1
                    else ""
                )
                out.append(
                    f"{nombre_modelo(x.modelo)}: {COMPONENTES[c].lower()} con alertas en {len(buses)} de "
                    f"{len(x.unidades)} unidades ({_pct(len(buses) / len(x.unidades))})"
                    + (f", {donde}." if donde else ".")
                )
    rojo = sum(1 for v in vida if v["estado"] == "rojo")
    ambar = sum(1 for v in vida if v["estado"] == "ambar")
    if rojo or ambar:
        out.append(f"Vida útil: {_n(rojo, 'sensor', 'sensores')} al 90 % o más (cambio prioritario) "
                   f"y {ambar} al 80 %.")
    if sin_senal:
        out.append(f"{sin_senal} {'unidad' if sin_senal == 1 else 'unidades'} sin señal por más de 1 hora.")
    return out


def _vence_en(v: dict, dias: float) -> bool:
    d = v.get("dias_restantes")
    return d is not None and d <= dias


def por_tipo_sensor(vida: list[dict]) -> list[dict]:
    grupos: dict[str, list[dict]] = {}
    for v in vida:
        grupos.setdefault(v["sensor"], []).append(v)
    out = []
    for vs in grupos.values():
        proximo = min(
            (v for v in vs if v.get("dias_restantes") is not None),
            key=lambda v: v["dias_restantes"],
            default=None,
        )
        out.append(
            {
                "nombre": vs[0]["nombre"],
                "modelo": vs[0]["modelo"],
                "instalados": len(vs),
                "promedio": sum(v["pct"] for v in vs) / len(vs),
                "verde": sum(v["estado"] == "verde" for v in vs),
                "ambar": sum(v["estado"] == "ambar" for v in vs),
                "rojo": sum(v["estado"] == "rojo" for v in vs),
                "en30": sum(_vence_en(v, 30) for v in vs),
                "en90": sum(_vence_en(v, 90) for v in vs),
                "proximo": proximo,
            }
        )
    return sorted(out, key=lambda t: (-t["rojo"], -t["ambar"], -t["promedio"]))


def _alertas_csv(alertas: list[AlertEvent], empresa_de: dict[str, str]) -> str:
    return csv(
        [
            ["fecha", "unidad", "empresa", "severidad", "codigo", "alerta", "valor"],
            *(
                [
                    a.creada_en.isoformat(),
                    a.bus_id,
                    empresa_de.get(a.bus_id, ""),
                    a.severidad,
                    a.tipo,
                    a.mensaje,
                    "" if a.valor is None else a.valor,
                ]
                for a in alertas
            ),
        ]
    )


# ---------------------------------------------------------------- datos


async def _datos(
    db, buses: list[str], desde: datetime
) -> tuple[dict[str, dict], list[AlertEvent], list[dict]]:
    from app.db import repository

    info = {b["bus_id"]: b for b in await repository.list_buses(db, buses)}
    alertas = [_alerta(f) for f in await repository.recent_alerts(db, buses, desde, 20_000)]
    try:
        ahora = datetime.now(UTC)
        vida = [vida_util.calcular(f, ahora) for f in await repository.vida_util(db, buses)]
    except asyncpg.UndefinedTableError:
        vida = []
    return info, alertas, vida


def _sin_senal(info: dict[str, dict], buses: list[str], ahora: datetime, segundos: float) -> list[str]:
    out = []
    for b in buses:
        ultima = (info.get(b) or {}).get("ultima")
        if ultima is None or (ahora - ultima).total_seconds() > segundos:
            out.append(b)
    return out


# ---------------------------------------------------------------- resumen diario (responsable)


async def resumen_diario(
    db, empresa: Empresa, origen: str, zona: str, contacto: str, ahora: datetime | None = None
) -> Reporte:
    ahora = ahora or datetime.now(UTC)
    buses = list(empresa.buses)
    info, alertas, vida = await _datos(db, buses, ahora - DIA)
    dia = [a for a in alertas if a.creada_en >= ahora - DIA]
    por_cat = Counter(policy.categoria(a) for a in dia)
    sin_senal = _sin_senal(info, buses, ahora, policy.SIN_SENAL_RESPONSABLE_S)
    rojo = sorted((v for v in vida if v["estado"] == "rojo"), key=lambda v: -v["pct"])
    ambar = sorted((v for v in vida if v["estado"] == "ambar"), key=lambda v: v.get("dias_restantes") or 1e9)
    fecha_local = ahora.astimezone(ZoneInfo(zona)).strftime("%d/%m/%Y")

    lineas = [
        f"Resumen diario · {empresa.nombre} · {fecha_local}",
        "",
        "ESTADO DE LA FLOTA",
        f"- Unidades: {len(buses)} · reportando: {len(buses) - len(sin_senal)} · sin señal: {len(sin_senal)}"
        + (f" ({', '.join(sin_senal)})" if sin_senal else ""),
        f"- Alertas en las últimas 24 h: {len(dia)}"
        + (
            f" (emergencias: {por_cat['seguridad']}, operación: {por_cat['operacion']}, "
            f"sin señal: {por_cat['senal']})"
            if dia
            else ""
        ),
    ]
    if dia:
        top_bus = Counter(a.bus_id for a in dia).most_common(3)
        top_tipo = Counter(a.tipo for a in dia if not a.tipo.startswith("vida_util_")).most_common(3)
        lineas.append("- Unidades con más alertas: " + ", ".join(f"{b} ({n})" for b, n in top_bus))
        if top_tipo:
            lineas.append(
                "- Lo que más se repitió: "
                + ", ".join(f"{policy.ETIQUETAS.get(t, t)} ({n})" for t, n in top_tipo)
            )
    if por_cat["seguridad"]:
        lineas.append(
            "- Atención: hubo emergencias (extintor o salida de emergencia). Revisa que estén resueltas."
        )

    lineas += ["", "MANTENIMIENTO"]
    if not rojo and not ambar:
        lineas.append("- Ningún sensor cerca del final de su vida útil.")
    for v in rojo:
        lineas.append(
            f"- CAMBIAR YA · {v['bus_id']} · "
            f"sensor de {policy.minuscula_inicial(v['nombre'])} ({v['modelo']}) "
            f"al {v['pct']:.0f} %"
        )
    for v in ambar:
        lineas.append(
            f"- Próximo · {v['bus_id']} · sensor de {policy.minuscula_inicial(v['nombre'])} ({v['modelo']}) "
            f"al {v['pct']:.0f} %, "
            f"llega al 100 % el {_fecha(v.get('fecha_estimada'))}"
        )
    if rojo or ambar:
        lineas += [
            "",
            "Recomendación: cambia los sensores marcados como CAMBIAR YA esta semana y programa los "
            "próximos en el "
            "siguiente servicio de cada unidad. Así no sacas unidades de ruta por una falla.",
            f"Contacto de posventa: {contacto}",
        ]
    lineas += [
        "",
        f"Detalle en el dashboard: {origen}/#tab=inicio",
        "Adjunto: alertas de las últimas 24 h (CSV).",
        "",
        "— Linked Buses. Reporte automático; no respondas a este correo.",
    ]
    empresa_de = {b: empresa.nombre for b in buses}
    html = correo_html.render(
        titulo=f"Resumen diario · {empresa.nombre}",
        intro=f"{fecha_local} · estado de tus unidades, alertas de las últimas 24 h y mantenimiento.",
        tono="critica" if por_cat["seguridad"] or rojo
        else ("advertencia" if dia or ambar or sin_senal else "ok"),
        etiqueta="Resumen diario",
        datos=[
            ("Unidades reportando", f"{len(buses) - len(sin_senal)} de {len(buses)}"),
            ("Alertas en 24 h", str(len(dia))),
            ("Sensores por cambiar", str(len(rojo))),
        ],
        secciones=correo_html.desde_lineas(lineas[2:]),
        boton=("Abrir el resumen", f"{origen}/#tab=inicio"),
        enlaces=[("Mantenimiento", f"{origen}/#tab=mantenimiento"), ("Alertas", f"{origen}/#tab=alertas")],
        pie="Reporte automático de Linked Buses · alertas de 24 h en el CSV adjunto. "
        "No respondas a este correo.",
    )
    return Reporte(
        asunto=f"Resumen diario · {empresa.nombre} · {_n(len(dia), 'alerta', 'alertas')} · "
        f"{_n(len(rojo), 'sensor', 'sensores')} por cambiar",
        texto="\n".join(lineas),
        html=html,
        adjuntos=[{"nombre": f"alertas-24h-{empresa.id}.csv", "contenido": _alertas_csv(dia, empresa_de)}],
    )


# ---------------------------------------------------------------- reporte de confiabilidad (técnico, diario)


async def reporte_tecnico(
    db, auth: AuthService, origen: str, zona: str, ahora: datetime | None = None, dias: int = 1
) -> Reporte:
    from app.db import repository

    ahora = ahora or datetime.now(UTC)
    periodo = "últimas 24 h" if dias == 1 else f"últimos {dias} días"
    anterior = "el día anterior" if dias == 1 else "el periodo anterior"
    empresas = [e for e in auth.assignments.empresas.values() if e.buses]
    empresa_de = {b: e.nombre for e in empresas for b in e.buses}
    buses = sorted(empresa_de)
    info, alertas, vida = await _datos(db, buses, ahora - 2 * dias * DIA)
    modelos = {b: (info.get(b) or {}).get("modelo") or "sin modelo" for b in buses}
    m = metricas_por_modelo(modelos, alertas, ahora, dias)
    prom = promedio(m)
    recientes = [a for a in alertas if a.creada_en >= ahora - dias * DIA]
    cortes = Counter(modelos[a.bus_id] for a in recientes if a.tipo == policy.SIN_SENAL)
    sin_senal = _sin_senal(info, buses, ahora, policy.SIN_SENAL_TECNICO_S)
    try:
        seg = await repository.security_stats(db, ahora - dias * DIA)
        eventos = await repository.recent_security_events(db, ahora - dias * DIA, 5000)
    except (OSError, asyncpg.PostgresError):
        seg, eventos = {"aceptados": 0, "bloqueados": 0}, []
    por_ataque = Counter(policy.ATAQUE_ETIQUETA.get(e["tipo"], e["tipo"]) for e in eventos)
    tipos = por_tipo_sensor(vida)
    fecha_local = ahora.astimezone(ZoneInfo(zona)).strftime("%d/%m/%Y")

    lineas = [
        f"Reporte diario de confiabilidad · {fecha_local}",
        f"{_n(len(buses), 'unidad', 'unidades')} · {_n(len(empresas), 'cliente', 'clientes')} · "
        f"{_n(len(m), 'modelo', 'modelos')} · {periodo}",
        "",
        "HALLAZGOS",
        *(
            f"- {h}"
            for h in hallazgos(
                m, {b: e for b, e in empresa_de.items()}, vida, len(sin_senal), seg["bloqueados"], dias
            )
            or ["Sin hallazgos: el producto opera dentro de lo normal."]
        ),
        "",
        f"CONFIABILIDAD POR MODELO (alertas por unidad al día · promedio de la flota {prom:.2f})",
    ]
    for x in m:
        tendencia = ""
        if x.previo:
            d = (x.por_unidad_dia - x.previo) / x.previo
            tendencia = f" · {'▲' if d > 0 else '▼'} {abs(d) * 100:.0f} % vs. {anterior}"
        peor = (
            f" · más falla: {COMPONENTES[x.peor].lower()} ({len(x.afectadas[x.peor])} de {len(x.unidades)})"
            if x.peor
            else ""
        )
        lineas.append(
            f"- {nombre_modelo(x.modelo)}: {_n(len(x.unidades), 'unidad', 'unidades')} · "
            f"{x.por_unidad_dia:.2f}{tendencia}{peor}"
        )

    lineas += ["", "VIDA ÚTIL DE SENSORES (posventa)"]
    if not tipos:
        lineas.append("- Sin datos de vida útil.")
    for t in tipos:
        prox = t["proximo"]
        lineas.append(
            f"- {t['nombre']} ({t['modelo']}): {_n(t['instalados'], 'instalado', 'instalados')} · "
            f"desgaste promedio {t['promedio']:.0f} % · cambiar: {t['rojo']} · aviso: {t['ambar']} · "
            f"cambios en 30 d: {t['en30']} · en 90 d: {t['en90']}"
            + (f" · próximo: {prox['bus_id']} el {_fecha(prox.get('fecha_estimada'))}" if prox else "")
        )

    lineas += [
        "",
        "CONECTIVIDAD",
        f"- Cortes de señal de más de 15 min ({periodo}): {sum(cortes.values())}"
        + (
            " (" + ", ".join(f"{nombre_modelo(k)}: {n}" for k, n in cortes.most_common()) + ")"
            if cortes
            else ""
        ),
        f"- Sin señal ahora por más de 1 h: {len(sin_senal)}"
        + (f" ({', '.join(sin_senal)})" if sin_senal else ""),
        "",
        "CIBERSEGURIDAD",
        f"- Lecturas aceptadas: {seg['aceptados']} · mensajes rechazados: {seg['bloqueados']}",
        *(f"- {k}: {n}" for k, n in por_ataque.most_common()),
        "",
        f"Detalle en el dashboard: {origen}/#tab=inicio",
        f"Adjuntos: reporte por modelo, plan de reemplazos de sensores y alertas ({periodo}, CSV).",
        "",
        "— Linked Buses. Reporte automático; no respondas a este correo.",
    ]

    reporte_modelos = csv(
        [
            [
                "modelo",
                "unidades",
                f"alertas ({dias} d)",
                "alertas por unidad al dia",
                "periodo anterior",
                "componente que mas falla",
                *(f"% unidades afectadas: {c}" for c in COMPONENTES.values()),
            ],
            *(
                [
                    nombre_modelo(x.modelo),
                    len(x.unidades),
                    x.alertas,
                    f"{x.por_unidad_dia:.2f}",
                    "" if x.previo is None else f"{x.previo:.2f}",
                    COMPONENTES[x.peor] if x.peor else "",
                    *(round(100 * len(x.afectadas.get(c, ())) / len(x.unidades)) for c in COMPONENTES),
                ]
                for x in m
            ),
        ]
    )
    plan = csv(
        [
            [
                "sensor",
                "modelo",
                "instalados",
                "desgaste promedio %",
                "normal",
                "aviso (80 %)",
                "cambiar (90 %)",
                "cambios en 30 d",
                "cambios en 90 d",
                "proximo cambio",
                "unidad",
            ],
            *(
                [
                    t["nombre"],
                    t["modelo"],
                    t["instalados"],
                    f"{t['promedio']:.1f}",
                    t["verde"],
                    t["ambar"],
                    t["rojo"],
                    t["en30"],
                    t["en90"],
                    (t["proximo"] or {}).get("fecha_estimada") or "",
                    (t["proximo"] or {}).get("bus_id", ""),
                ]
                for t in tipos
            ),
        ]
    )
    fecha = ahora.date().isoformat()
    rojos = sum(t["rojo"] for t in tipos)
    html = correo_html.render(
        titulo="Reporte diario de confiabilidad" if dias == 1 else "Reporte de confiabilidad",
        intro=f"{fecha_local} · {lineas[1]}. Lo que falló, en qué modelo, qué sensores cambiar y qué "
        "ataques se bloquearon.",
        tono="critica" if seg["bloqueados"] else ("advertencia" if rojos or sin_senal else "ok"),
        etiqueta="Ingeniería · resumen del día" if dias == 1 else "Ingeniería",
        datos=[
            ("Alertas por unidad al día", f"{prom:.2f}"),
            ("Sensores por cambiar", str(rojos)),
            ("Sin señal por más de 1 h", str(len(sin_senal))),
            ("Mensajes rechazados", str(seg["bloqueados"])),
        ],
        secciones=correo_html.desde_lineas(lineas[3:]),
        boton=("Abrir Ingeniería", f"{origen}/#tab=componentes"),
        enlaces=[
            ("Modelos", f"{origen}/#tab=modelos"),
            ("Vida útil", f"{origen}/#tab=mantenimiento"),
            ("Seguridad", f"{origen}/#tab=seguridad"),
        ],
        pie="Reporte automático de Linked Buses · datos completos en los CSV adjuntos. "
        "No respondas a este correo.",
    )
    sufijo = "24h" if dias == 1 else f"{dias}d"
    return Reporte(
        asunto=f"Confiabilidad del día · {fecha_local} · {_n(len(m), 'modelo', 'modelos')} · "
        f"{seg['bloqueados']} ataques bloqueados",
        texto="\n".join(lineas),
        adjuntos=[
            {"nombre": f"reporte-modelos-{fecha}.csv", "contenido": reporte_modelos},
            {"nombre": f"plan-reemplazos-{fecha}.csv", "contenido": plan},
            {"nombre": f"alertas-{sufijo}-{fecha}.csv", "contenido": _alertas_csv(recientes, empresa_de)},
        ],
        html=html,
    )


# ---------------------------------------------------------------- programación


async def programar(despachador, db, auth: AuthService, intervalo_s: float = INTERVALO_S) -> None:
    """Tarea de fondo: envía el resumen diario (responsable) y el de confiabilidad (técnico) a su hora."""
    s = auth.settings
    ultimo_diario: date | None = None
    ultimo_tecnico: date | None = None
    while True:
        await asyncio.sleep(intervalo_s)
        try:
            local = datetime.now(ZoneInfo(s.zona_horaria))
        except (KeyError, ValueError):
            local = datetime.now(UTC)
        try:
            if local.hour == s.resumen_diario_hora and ultimo_diario != local.date():
                ultimo_diario = local.date()
                for e in auth.assignments.empresas.values():
                    para = despachador.correos_empresa.get(e.id)  # solo la empresa (ver correos_de)
                    if e.buses and para:
                        r = await resumen_diario(
                            db, e, s.public_origin, s.zona_horaria, despachador.contacto_posventa
                        )
                        await despachador.enviar_correo(r.a_dict(), para)
            if local.hour == s.resumen_tecnico_hora and ultimo_tecnico != local.date():
                ultimo_tecnico = local.date()
                if s.correos_tecnicos:
                    r = await reporte_tecnico(db, auth, s.public_origin, s.zona_horaria)
                    await despachador.enviar_correo(r.a_dict(), s.correos_tecnicos)
        except (OSError, asyncpg.PostgresError) as exc:
            logger.error("No se pudo generar un reporte programado (%s)", type(exc).__name__)
