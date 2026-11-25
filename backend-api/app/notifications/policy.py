"""Reglas de las notificaciones: quién recibe qué, por qué canal, cada cuánto y con qué contenido.

Decisiones (ver docs/notificaciones.md):
  - Por ROL y CATEGORÍA, no por severidad: cada quien recibe lo que puede atender.
      · Responsable (opera la flota): seguridad del pasajero al instante; operación y unidades sin señal
        agrupadas; mantenimiento (sensor al 90 % de su vida útil) en silencio.
      · Técnico (Volvo, producto): solo seguridad. Ataques al instante (después, un resumen cada 15 min) en el
        navegador y por correo (como máximo uno por hora). Las alertas de sensores de cada unidad no le
        llegan: las ve juntas en el reporte diario de confiabilidad (reportes.py) y en el dashboard.
      · Chofer: nada en el celular; va manejando.
  - Correo: emergencias (seguridad del pasajero) y posventa (vida útil) a la empresa de la unidad; ataques a
    los técnicos; reportes diarios (reportes.py). En HTML con la marca (correo_html.py) y enlace directo a la
    unidad o pestaña (#tab=…&bus=…).
  - Contenido mínimo en el aviso: unidad + texto fijo, sin valores de sensores ni nombres. La notificación
    pasa por el servicio push del navegador (Google, Mozilla, Apple) y se ve en la pantalla de bloqueo.
  - Anti-spam: el motor de alertas emite una sola vez mientras la condición sigue activa; una misma alerta
    (unidad + familia: "alta" y "baja" del mismo sensor cuentan como una) no se repite antes de COOLDOWN_S
    (APP_NOTIF_ENFRIAMIENTO_S, 1 h): un valor que oscila cerca del umbral, o sensores que se mueven en una
    demostración, no generan una ráfaga. Los avisos "agrupados" se juntan en ventanas de VENTANA_S por
    usuario.
  - Solo se envía a servicios push conocidos (evita que el notificador haga peticiones a URLs
    arbitrarias que un usuario registre como "suscripción": SSRF).
"""

import re
import time
from collections import Counter
from dataclasses import dataclass, field
from typing import Literal
from urllib.parse import quote, urlsplit
from zoneinfo import ZoneInfo

from app.contracts import AlertEvent, SecurityEvent, Severidad
from app.notifications import correo_html
from app.security.auth import Role

COOLDOWN_S = 3600
# Ventana de agrupación por usuario: el primer aviso sale al instante; lo que llegue en los siguientes
# VENTANA_S se envía junto en un solo aviso ("3 unidades requieren atención").
VENTANA_S = 180
# Ataques: el primero al instante; después, como máximo un resumen cada ATAQUES_S (navegador) y cada
# ATAQUES_CORREO_S (correo a los técnicos).
ATAQUES_S = 900
ATAQUES_CORREO_S = 3600
# Unidad sin datos: aviso al responsable a los 15 min. El técnico ve las de más de 1 h en su reporte diario.
SIN_SENAL_RESPONSABLE_S = 15 * 60
SIN_SENAL_TECNICO_S = 60 * 60
SIN_SENAL = "sin_senal"  # se guarda como alerta (bitácora y análisis de conectividad)

Categoria = Literal["seguridad", "operacion", "senal", "mantenimiento", "info"]
Modo = Literal["inmediato", "agrupado", "silencioso"]


def categoria(alert: AlertEvent) -> Categoria:
    t = alert.tipo
    if t.startswith(("extintor_", "salida_emergencia")):
        return "seguridad"
    if t.startswith("vida_util_"):
        return "mantenimiento"
    if t.startswith(SIN_SENAL):
        return "senal"
    if alert.severidad == "info":
        return "info"
    return "operacion"


# Qué hace cada rol con cada categoría (ausente = no recibe aviso; lo ve en el dashboard).
POLITICA: dict[Role, dict[Categoria, Modo]] = {
    "responsable": {
        "seguridad": "inmediato", "operacion": "agrupado", "senal": "agrupado", "mantenimiento": "silencioso",
    },
    "tecnico": {},  # solo ataques (eventos de seguridad), ver notificar_ataque; lo demás, reporte diario
    "chofer": {},
}

# Lo que se le explica a cada rol en el dashboard ("Avisos en este dispositivo").
DESCRIPCION: dict[Role, list[str]] = {
    "responsable": [
        "Emergencias (extintor, salida de emergencia) al instante",
        "Unidades que requieren atención o sin señal (15 min), agrupadas",
        "Sensores que ya hay que cambiar, sin sonido",
        "La misma alerta de una unidad no se repite antes de 1 hora",
    ],
    "tecnico": [
        "Solo seguridad: ataques bloqueados al instante; después, un resumen cada 15 min",
        "Las alertas de sensores no llegan aquí: van en el reporte diario de confiabilidad",
    ],
    "chofer": [],
}


def modo(role: Role, alert: AlertEvent) -> Modo | None:
    """Cómo recibe `role` esta alerta en el navegador; None = no se le avisa."""
    cat = categoria(alert)
    m = POLITICA.get(role, {}).get(cat)
    if m is None:
        return None
    if cat == "mantenimiento" and not alert.tipo.startswith("vida_util_rojo_"):
        return None  # 80 %: va por correo de posventa y al dashboard, no al celular
    if cat == "senal" and alert.tipo != SIN_SENAL:
        return None
    return m


def recibe(role: Role, alert: AlertEvent) -> bool:
    return modo(role, alert) is not None


def aplica(role: Role) -> bool:
    """El rol recibe algún aviso en el navegador."""
    return bool(POLITICA.get(role)) or role == "tecnico"


# Correo: emergencias y posventa a la empresa de la unidad.
CORREO_CATEGORIAS: frozenset[Categoria] = frozenset({"seguridad", "mantenimiento"})

# Texto fijo por tipo de alerta (sin valores). Tipos nuevos usan ETIQUETA_GENERICA.
ETIQUETAS: dict[str, str] = {
    "ac_temp_alta": "Aire acondicionado por encima del rango",
    "ac_temp_baja": "Aire acondicionado por debajo del rango",
    "wc_nivel_bajo": "Nivel del sanitario bajo",
    "wc_puerta_abierta_prolongada": "Puerta del sanitario abierta demasiado tiempo",
    "luz_baja": "Iluminación interior baja",
    "cabina_temp_alta": "Temperatura de cabina alta",
    "cabina_temp_baja": "Temperatura de cabina baja",
    "cabina_humedad_alta": "Humedad de cabina alta",
    "cabina_humedad_baja": "Humedad de cabina baja",
    "cabina_co2_alto": "CO₂ alto en cabina",
    "wc_agua_baja": "Agua del lavabo baja",
    "extintor_sin_presion": "Extintor sin presión",
    "salida_emergencia_abierta": "Salida de emergencia abierta",
}
# Vida útil de sensores (app/vida_util.py): aviso preventivo (ámbar) y cambio prioritario (rojo).
_SENSOR_VIDA = {"ac_temp_c": "temperatura del A/C", "wc_nivel_pct": "nivel del sanitario",
                "wc_puerta_abierta": "puerta del sanitario"}
for _s, _n in _SENSOR_VIDA.items():
    ETIQUETAS[f"vida_util_ambar_{_s}"] = f"Programar cambio del sensor de {_n}"
    ETIQUETAS[f"vida_util_rojo_{_s}"] = f"Cambio prioritario del sensor de {_n}"
ETIQUETAS[SIN_SENAL] = "Sin datos de la unidad desde hace 15 minutos"
ETIQUETA_GENERICA = "Revisa el estado de la unidad"

TITULO: dict[Categoria, str] = {
    "seguridad": "Emergencia",
    "operacion": "Atención",
    "senal": "Sin señal",
    "mantenimiento": "Mantenimiento",
    "info": "Aviso",
}
# Prioridad que entiende el service worker (sw.js): "critica" se queda en pantalla hasta atenderla.
PRIORIDAD: dict[Categoria, Severidad] = {
    "seguridad": "critica", "operacion": "advertencia", "senal": "advertencia",
    "mantenimiento": "info", "info": "info",
}
# Urgencia y vigencia del mensaje en el servicio push (Web Push: Urgency y TTL).
URGENCIA: dict[Categoria, str] = {
    "seguridad": "high", "operacion": "normal", "senal": "normal", "mantenimiento": "low", "info": "low",
}
TTL_S: dict[Categoria, int] = {
    "seguridad": 3600, "operacion": 1800, "senal": 1800, "mantenimiento": 86400, "info": 600,
}

# Texto fijo por tipo de rechazo (nunca datos del mensaje: los controla el atacante).
ATAQUE_ETIQUETA: dict[str, str] = {
    "firma_invalida": "firma inválida",
    "replay_seq": "mensaje repetido (replay)",
    "replay_nonce": "mensaje repetido (replay)",
    "fuera_de_ventana": "mensaje fuera de su ventana de tiempo",
    "esquema_invalido": "formato inválido",
    "payload_malformado": "formato inválido",
    "topico_no_coincide": "tópico que no corresponde a la unidad",
    "bus_desconocido": "unidad desconocida",
    "bus_no_registrado": "unidad no registrada",
}

PUSH_HOSTS = (
    "fcm.googleapis.com",                 # Chrome, Edge, Android
    "updates.push.services.mozilla.com",  # Firefox
    "push.apple.com",                     # Safari / iOS (web.push.apple.com)
    "notify.windows.com",                 # Edge heredado
)
MAX_ENDPOINT = 1024
MAX_CLAVE = 256


def endpoint_permitido(endpoint: str) -> bool:
    if not endpoint or len(endpoint) > MAX_ENDPOINT:
        return False
    try:
        url = urlsplit(endpoint)
    except ValueError:
        return False
    if url.scheme != "https" or url.username or url.password or url.port not in (None, 443):
        return False
    host = (url.hostname or "").lower()
    return any(host == h or host.endswith("." + h) for h in PUSH_HOSTS)


def minuscula_inicial(texto: str) -> str:
    """"Temperatura del A/C" → "temperatura del A/C" (respeta siglas)."""
    return texto[:1].lower() + texto[1:]


def etiqueta(alert: AlertEvent) -> str:
    return ETIQUETAS.get(alert.tipo, ETIQUETA_GENERICA)


def familia(tipo: str) -> str:
    """"ac_temp_alta" y "ac_temp_baja" → "ac_temp": la clave del enfriamiento. Un valor que salta de un
    extremo al otro (sensor movido, mal colocado) cuenta como el mismo problema."""
    return re.sub(r"_(alta|baja|alto|bajo)$", "", tipo)


def enlace(cat: Categoria | str, bus_id: str | None = None) -> str:
    """Ruta del dashboard para un aviso: la pestaña que lo atiende y, si aplica, la unidad abierta."""
    tab = {"mantenimiento": "mantenimiento", "ataque": "seguridad"}.get(cat, "unidades")
    return f"/#tab={tab}" + (f"&bus={quote(bus_id, safe='')}" if bus_id else "")


def payload(alert: AlertEvent) -> dict[str, object]:
    """Contenido que verá el usuario. `tag` agrupa: la misma alerta reemplaza a la anterior."""
    cat = categoria(alert)
    return {
        "title": f"{TITULO[cat]} · {alert.bus_id}",
        "body": etiqueta(alert),
        "tag": f"{alert.bus_id}:{alert.tipo}",
        "severidad": PRIORIDAD[cat],
        "url": enlace(cat, alert.bus_id),
    }


def payload_grupo(alertas: list[AlertEvent]) -> dict[str, object]:
    """Un solo aviso para varias alertas juntas en la ventana de agrupación."""
    unidades = sorted({a.bus_id for a in alertas})
    lineas = [f"{a.bus_id}: {etiqueta(a)}" for a in alertas[:3]]
    if len(alertas) > 3:
        lineas.append(f"y {len(alertas) - 3} más")
    n = len(unidades)
    return {
        "title": f"{n} {'unidad requiere' if n == 1 else 'unidades requieren'} atención",
        "body": "\n".join(lineas),
        "tag": "grupo",
        "severidad": "advertencia",
        "url": enlace("operacion", unidades[0] if n == 1 else None),
    }


def payload_ataque(evento: SecurityEvent) -> dict[str, object]:
    return {
        "title": "Ataque bloqueado",
        "body": f"Se rechazó un mensaje: {ATAQUE_ETIQUETA.get(evento.tipo, 'mensaje no válido')}.",
        "tag": "ataques",
        "severidad": "critica",
        "url": enlace("ataque"),
    }


def payload_ataques(n: int, minutos: int) -> dict[str, object]:
    return {
        "title": "Ataques bloqueados",
        "body": f"{n} {'mensaje rechazado' if n == 1 else 'mensajes rechazados'} "
                f"en los últimos {minutos} min.",
        "tag": "ataques",
        "severidad": "critica",
        "url": enlace("ataque"),
    }


def _hora(alert: AlertEvent, zona: str) -> str:
    try:
        return alert.creada_en.astimezone(ZoneInfo(zona)).strftime("%d/%m/%Y %H:%M")
    except (KeyError, ValueError):
        return alert.creada_en.strftime("%d/%m/%Y %H:%M UTC")


def correo(alert: AlertEvent, origen: str, zona: str) -> dict[str, object]:
    """Correo de emergencia. Igual de mínimo que el aviso: sin valores de sensores."""
    cat = categoria(alert)
    url = origen + enlace(cat, alert.bus_id)
    hora = _hora(alert, zona)
    return {
        "asunto": f"{TITULO[cat]} · {alert.bus_id} — {etiqueta(alert)}",
        "texto": (
            f"{TITULO[cat]} en la unidad {alert.bus_id}.\n\n"
            f"{etiqueta(alert)}\n"
            f"Detectada: {hora}\n\n"
            f"Abrir la unidad en el dashboard: {url}\n\n"
            "— Linked Buses. Aviso automático; no respondas a este correo."
        ),
        "html": correo_html.render(
            titulo=etiqueta(alert),
            intro=f"Se detectó en la unidad {alert.bus_id}. Confirma con el operador que esté atendida.",
            tono="critica" if cat == "seguridad" else "advertencia",
            etiqueta=TITULO[cat],
            datos=[("Unidad", alert.bus_id), ("Detectada", hora)],
            boton=(f"Abrir {alert.bus_id}", url),
            enlaces=[("Bitácora de alertas", f"{origen}/#tab=alertas")],
        ),
    }


def correo_posventa(
    alert: AlertEvent, empresa: str, origen: str, zona: str, contacto: str,
) -> dict[str, object]:
    """Correo de posventa al responsable cuando un sensor llega al 80 % o al 90 % de su vida útil.

    Le dice qué pasa, qué le recomendamos hacer, qué refacción pedir y a quién contactar.
    """
    from app.vida_util import CATALOGO  # import diferido: vida_util importa contratos, no policy

    rojo = alert.tipo.startswith("vida_util_rojo_")
    sensor = alert.tipo.removeprefix("vida_util_rojo_").removeprefix("vida_util_ambar_")
    cat = CATALOGO.get(sensor)
    nombre = minuscula_inicial(cat.nombre) if cat else "un sensor"
    refaccion = f"sensor {cat.modelo}" if cat else "sensor de reemplazo"
    pct = f"{alert.valor:.0f} %" if alert.valor is not None else ("90 %" if rojo else "80 %")
    recomendacion = (
        "Cambio prioritario: agenda el cambio esta semana. Pasado el 90 % la probabilidad de falla aumenta y "
        "un sensor que falla deja de avisar si algo sale de rango en ruta."
        if rojo else
        "Programa el cambio en el próximo servicio de la unidad, así no tienes que sacarla de ruta "
        "solo para esto."
    )
    url = origen + enlace("mantenimiento", alert.bus_id)
    html = correo_html.render(
        titulo=f"Sensor de {nombre} al {pct} de su vida útil",
        intro=f"Unidad {alert.bus_id} · {empresa}. {alert.mensaje}.",
        tono="critica" if rojo else "advertencia",
        etiqueta="Cambio prioritario" if rojo else "Mantenimiento próximo",
        datos=[("Unidad", alert.bus_id), ("Vida útil usada", pct), ("Refacción", refaccion),
               ("Contacto de posventa", contacto), ("Detectado", _hora(alert, zona))],
        nota=recomendacion,
        boton=("Ver la vida útil de la unidad", url),
        enlaces=[("Registrar el cambio", url)],
        pie="Linked Buses · Posventa. Cuando cambies el sensor, regístralo en el dashboard para reiniciar el "
            "contador. Aviso automático; no respondas a este correo.",
    )
    return {
        "html": html,
        "asunto": f"{'Cambio prioritario' if rojo else 'Mantenimiento próximo'} · {alert.bus_id} "
                  f"— sensor de {nombre}",
        "texto": (
            f"Hola, equipo de {empresa}:\n\n"
            f"El sensor de {nombre} de la unidad {alert.bus_id} llegó al {pct} de su vida útil "
            f"({_hora(alert, zona)}).\n"
            f"{alert.mensaje}.\n\n"
            f"Recomendación\n{recomendacion}\n\n"
            f"Refacción: {refaccion}.\n"
            f"Contacto de posventa: {contacto}\n\n"
            "Cuando lo cambies, regístralo en el dashboard (Mantenimiento → Registrar cambio) "
            "para reiniciar el "
            f"contador: {url}\n\n"
            "— Linked Buses · Posventa. Aviso automático; no respondas a este correo."
        ),
    }


def correo_ataques(
    eventos: list[SecurityEvent], origen: str, minutos: int | None = None
) -> dict[str, object]:
    """Correo a los técnicos: mensajes rechazados por el servidor. Sin contenido de los mensajes (lo controla
    el atacante): solo cuántos, de qué tipo y a qué unidad decían pertenecer."""
    n = len(eventos)
    por_tipo = Counter(ATAQUE_ETIQUETA.get(e.tipo, "mensaje no válido") for e in eventos)
    # Dato del atacante: recortado y escapado.
    unidades = sorted({e.bus_id[:40] for e in eventos if e.bus_id})[:5]
    cuando = f"en los últimos {minutos} min" if minutos else "hace un momento"
    url = origen + enlace("ataque")
    titulo = f"{n} {'mensaje rechazado' if n == 1 else 'mensajes rechazados'} {cuando}"
    lineas = [f"- {t}: {k}" for t, k in por_tipo.most_common()]
    return {
        "asunto": f"Ataque bloqueado · {titulo}",
        "texto": (
            f"El servidor rechazó {titulo}. Ningún dato se guardó.\n\n"
            + "\n".join(lineas)
            + (f"\nUnidades que decían ser: {', '.join(unidades)}" if unidades else "")
            + f"\n\nRevisar en el dashboard: {url}\n\n"
            "— Linked Buses. Aviso automático; no respondas a este correo."
        ),
        "html": correo_html.render(
            titulo=titulo[:1].upper() + titulo[1:],
            intro="El servidor los bloqueó y no guardó ningún dato. Revisa si es un ataque o un equipo mal "
                  "configurado.",
            tono="critica",
            etiqueta="Ataque bloqueado",
            datos=[(t, str(k)) for t, k in por_tipo.most_common()]
            + ([("Unidad que decía ser", ", ".join(unidades))] if unidades else []),
            boton=("Abrir Seguridad", url),
            enlaces=[("Auditoría", f"{origen}/#tab=auditoria")],
        ),
    }


@dataclass
class Enfriamiento:
    """Evita repetir la misma alerta (unidad + familia del tipo) antes de `segundos`."""

    segundos: float = COOLDOWN_S
    _ultimo: dict[tuple[str, str], float] = field(default_factory=dict)

    def permitir(self, bus_id: str, tipo: str, ahora: float | None = None) -> bool:
        ahora = time.monotonic() if ahora is None else ahora
        clave = (bus_id, familia(tipo))
        previo = self._ultimo.get(clave)
        if previo is not None and ahora - previo < self.segundos:
            return False
        self._ultimo[clave] = ahora
        return True
