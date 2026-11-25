"""Vista Ingeniería: qué falló, cómo falló, cada cuánto y por qué; y cuánto se usó cada componente.

Se calcula sobre la telemetría guardada de un periodo (24 h o 7 días), sin tablas nuevas.

USO
  - aperturas: cambios cerrada → abierta de la puerta del sanitario (HW-201).
  - agua: suma de lo que BAJA el nivel del tanque de agua limpia (HC-SR04). Una subida grande es una
    recarga. El sensor reporta % del tanque, así que el consumo se escala a la capacidad configurada
    (APP_TANQUE_AGUA_L, 200 L por defecto): el prototipo usa un recipiente pequeño y el % es el mismo.
    Se ignoran las lecturas con la unidad en movimiento (el agua se mueve) y los picos falsos.
  - km y horas de motor: del FMS Gateway, si la unidad lo tiene.

FALLAS DE SENSOR (no del autobús): un sensor que miente o calla
  - sin_lectura   el sensor dejó de venir en el mensaje mientras la unidad seguía reportando
  - sin_datos     la unidad completa dejó de reportar (> 30 s sin mensajes)
  - reinicio      DS18B20 leyendo exactamente 85.0 °C: su valor de encendido, señal de alimentación inestable
  - congelado     DS18B20 con el mismo valor exacto durante 30 min o más
  - salto         la temperatura cambia 8 °C o más entre dos lecturas seguidas
  - pico          HC-SR04 con una lectura aislada que se aleja 15 puntos o más de las vecinas (eco falso)
  - atascado      HW-201 sin cambiar de estado durante 6 h o más con la unidad reportando

FALLAS DE FUNCIÓN: el componente del autobús fuera de rango (alertas ac_temp_alta / ac_temp_baja).
"""

from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta

SENSORES = {
    "ac_temp_c": ("Temperatura del A/C", "DS18B20"),
    "wc_nivel_pct": ("Agua del sanitario", "HC-SR04"),
    "wc_puerta_abierta": ("Puerta del sanitario", "HW-201"),
}
TIPOS = {
    "sin_lectura": "Dejó de reportar",
    "sin_datos": "Unidad sin datos",
    "reinicio": "Lectura de reinicio (85 °C)",
    "congelado": "Valor congelado",
    "salto": "Salto imposible",
    "pico": "Lectura falsa aislada",
    "atascado": "Sin cambios por horas",
}
FUNCIONES = {"ac_temp_alta": "A/C por encima del rango", "ac_temp_baja": "A/C por debajo del rango"}

HUECO_S = 30
CONGELADO_S = 30 * 60
ATASCADO_S = 6 * 3600
SALTO_C = 8.0
PICO_PCT = 15.0
CONSUMO_MIN_PCT = 0.3     # menos que esto es ruido del ultrasónico
CONSUMO_MAX_PCT = 10.0    # una bajada mayor entre dos lecturas no es consumo real
RECARGA_PCT = 10.0


@dataclass
class Episodio:
    bus_id: str
    sensor: str  # clave del sensor o "unidad"
    tipo: str
    inicio: datetime
    fin: datetime
    lecturas: int = 1
    causa: str = ""
    en_movimiento: bool | None = None  # None = la unidad no tiene FMS

    def a_dict(self) -> dict:
        return {
            "bus_id": self.bus_id, "sensor": self.sensor, "tipo": self.tipo, "como": TIPOS[self.tipo],
            "inicio": self.inicio, "fin": self.fin,
            "duracion_s": round((self.fin - self.inicio).total_seconds()),
            "lecturas": self.lecturas, "causa": self.causa,
        }


@dataclass
class Uso:
    aperturas: int = 0
    agua_pct: float = 0.0
    recargas: int = 0
    km: float | None = None
    horas_motor: float | None = None
    frac_movimiento: float | None = None  # fracción de lecturas con la unidad en movimiento (FMS)
    serie: dict[datetime, list[float]] = field(default_factory=lambda: defaultdict(lambda: [0, 0.0]))


def _f(v) -> float | None:
    return None if v is None else float(v)


def _cubeta(ts: datetime, desde: datetime, bucket_s: int) -> datetime:
    return desde + timedelta(seconds=((ts - desde).total_seconds() // bucket_s) * bucket_s)


def _causa_sin_lectura(filas: list[dict], i0: int, i1: int, sensor: str, instalados: set[str]) -> str:
    otros = [s for s in instalados if s != sensor]
    if otros and all(all(filas[i][s] is None for s in otros) for i in range(i0, i1 + 1)):
        return "Fallan varios sensores a la vez: alimentación de los sensores o el STM32"
    return "Solo este sensor: el sensor o su cable/conector"


def _en_movimiento(fila: dict) -> bool | None:
    v = _f(fila.get("veh_velocidad_kmh"))
    return None if v is None else v > 0


def analizar_unidad(
    bus_id: str, filas: list[dict], desde: datetime, bucket_s: int
) -> tuple[Uso, list[Episodio]]:
    """`filas` en orden de seq (ts_recepcion, sensores y, si hay FMS, veh_*). Devuelve uso y fallas."""
    uso = Uso()
    eps: list[Episodio] = []
    if not filas:
        return uso, eps
    instalados = {s for s in SENSORES if any(f[s] is not None for f in filas)}

    def ep(sensor: str, tipo: str, i: int, j: int, causa: str, n: int = 1) -> Episodio:
        return Episodio(bus_id, sensor, tipo, filas[i]["ts_recepcion"], filas[j]["ts_recepcion"], n, causa,
                        _en_movimiento(filas[i]))

    mov = [m for m in (_en_movimiento(f) for f in filas) if m is not None]
    if mov:
        uso.frac_movimiento = sum(mov) / len(mov)

    # Unidad sin datos (huecos entre mensajes)
    for a, b in zip(filas, filas[1:], strict=False):
        if (b["ts_recepcion"] - a["ts_recepcion"]).total_seconds() > HUECO_S:
            eps.append(Episodio(bus_id, "unidad", "sin_datos", a["ts_recepcion"], b["ts_recepcion"], 0,
                                "Alimentación o conectividad del Arduino (no llegan mensajes)"))

    # Sensor ausente en mensajes que sí llegaron
    for s in instalados:
        i = 0
        while i < len(filas):
            if filas[i][s] is None:
                j = i
                while j + 1 < len(filas) and filas[j + 1][s] is None:
                    j += 1
                causa = _causa_sin_lectura(filas, i, j, s, instalados)
                eps.append(ep(s, "sin_lectura", i, j, causa, j - i + 1))
                i = j + 1
            else:
                i += 1

    # DS18B20
    ac = [(i, float(f["ac_temp_c"])) for i, f in enumerate(filas) if f["ac_temp_c"] is not None]
    for i, v in ac:
        if v == 85.0:
            eps.append(ep("ac_temp_c", "reinicio", i, i,
                          "El DS18B20 se reinició: alimentación inestable o cable largo sin resistencia"))
    ultimo_salto = -1
    for (i, a), (j, b) in zip(ac, ac[1:], strict=False):
        cerca = (filas[j]["ts_recepcion"] - filas[i]["ts_recepcion"]).total_seconds() <= 3 * HUECO_S
        if cerca and abs(b - a) >= SALTO_C and 85.0 not in (a, b) and i != ultimo_salto:
            eps.append(ep("ac_temp_c", "salto", j, j, "Conexión floja o ruido eléctrico en el cable"))
            ultimo_salto = j  # la vuelta al valor normal es parte del mismo salto
    k = 0
    while k < len(ac):
        m = k
        while m + 1 < len(ac) and ac[m + 1][1] == ac[k][1]:
            m += 1
        t0, t1 = filas[ac[k][0]]["ts_recepcion"], filas[ac[m][0]]["ts_recepcion"]
        if (t1 - t0).total_seconds() >= CONGELADO_S:
            eps.append(Episodio(bus_id, "ac_temp_c", "congelado", t0, t1, m - k + 1,
                                "El sensor no responde y se repite el último valor"))
        k = m + 1

    # HC-SR04: picos falsos y consumo de agua
    nv = [(i, float(f["wc_nivel_pct"])) for i, f in enumerate(filas) if f["wc_nivel_pct"] is not None]
    picos: set[int] = set()
    for (_, a), (j, b), (_, c) in zip(nv, nv[1:], nv[2:], strict=False):
        aislado = (b - a) * (b - c) > 0 and abs(a - c) < PICO_PCT / 2
        if aislado and abs(b - a) >= PICO_PCT and abs(b - c) >= PICO_PCT:
            picos.add(j)
            if not _en_movimiento(filas[j]):  # en movimiento es oleaje del agua: se descarta, no es falla
                eps.append(ep("wc_nivel_pct", "pico", j, j,
                              "Eco falso del ultrasónico: salpicadura, espuma o condensación en el sensor"))
    validas = [(i, v) for i, v in nv if i not in picos and not (_f(filas[i].get("veh_velocidad_kmh")) or 0)]
    for (_, a), (j, b) in zip(validas, validas[1:], strict=False):
        baja = a - b
        if CONSUMO_MIN_PCT <= baja <= CONSUMO_MAX_PCT:
            uso.agua_pct += baja
            uso.serie[_cubeta(filas[j]["ts_recepcion"], desde, bucket_s)][1] += baja
        elif b - a >= RECARGA_PCT:
            uso.recargas += 1

    # HW-201: aperturas y atascos
    pu = [(i, f["wc_puerta_abierta"]) for i, f in enumerate(filas) if f["wc_puerta_abierta"] is not None]
    for (_, a), (j, b) in zip(pu, pu[1:], strict=False):
        if b and not a:
            uso.aperturas += 1
            uso.serie[_cubeta(filas[j]["ts_recepcion"], desde, bucket_s)][0] += 1
    k = 0
    while k < len(pu):
        m = k
        while m + 1 < len(pu) and pu[m + 1][1] == pu[k][1]:
            m += 1
        t0, t1 = filas[pu[k][0]]["ts_recepcion"], filas[pu[m][0]]["ts_recepcion"]
        if (t1 - t0).total_seconds() >= ATASCADO_S:
            estado = "abierta" if pu[k][1] else "cerrada"
            eps.append(Episodio(bus_id, "wc_puerta_abierta", "atascado", t0, t1, m - k + 1,
                                f"Siempre {estado}: sensor obstruido, desalineado o sin alimentación"))
        k = m + 1

    # FMS
    for campo, attr in (("veh_odometro_km", "km"), ("veh_motor_horas", "horas_motor")):
        vals = [_f(f.get(campo)) for f in filas if f.get(campo) is not None]
        if vals:
            setattr(uso, attr, round(max(vals) - min(vals), 1))
    return uso, eps


def analizar(
    filas_por_bus: dict[str, list[dict]], alertas: list[dict], desde: datetime, hasta: datetime,
    bucket_s: int, tanque_l: float,
) -> dict:
    """Resultado completo para GET /api/ingenieria."""
    horas = max((hasta - desde).total_seconds() / 3600, 1e-9)
    litros = lambda pct: round(pct / 100 * tanque_l, 1)  # noqa: E731
    unidades, episodios = [], []
    frac_mov: dict[str, float | None] = {}
    serie_total: dict[datetime, list[float]] = defaultdict(lambda: [0, 0.0])
    for bus_id in sorted(filas_por_bus):
        uso, eps = analizar_unidad(bus_id, filas_por_bus[bus_id], desde, bucket_s)
        for t, (ap, pct) in uso.serie.items():
            serie_total[t][0] += ap
            serie_total[t][1] += pct
        episodios += eps
        frac_mov[bus_id] = uso.frac_movimiento
        unidades.append({
            "bus_id": bus_id, "aperturas": uso.aperturas, "agua_l": litros(uso.agua_pct),
            "recargas": uso.recargas, "km": uso.km, "horas_motor": uso.horas_motor, "fallas": len(eps),
        })

    grupos: dict[tuple[str, str, str], list[Episodio]] = defaultdict(list)
    for e in episodios:
        grupos[(e.bus_id, e.sensor, e.tipo)].append(e)
    resumen = []
    for (bus, sensor, tipo), lista in grupos.items():
        nombre, modelo = SENSORES.get(sensor, ("Arduino UNO Q", "unidad completa"))
        causa = Counter(e.causa for e in lista).most_common(1)[0][0]
        # Correlación con el FMS: ¿ocurre más en movimiento de lo que la unidad pasa en movimiento?
        base = frac_mov.get(bus)
        marcados = [e.en_movimiento for e in lista if e.en_movimiento is not None]
        if tipo != "pico" and base is not None and 0 < base < 1 and len(marcados) >= 3:
            en_mov = sum(marcados) / len(marcados)
            if en_mov >= min(0.95, base * 1.5):
                causa += (f". Ocurre {en_mov:.0%} en movimiento (la unidad se mueve {base:.0%}): "
                          "posible vibración")
            elif en_mov <= base / 2:
                causa += f". Ocurre sobre todo con la unidad detenida ({1 - en_mov:.0%} de las veces)"
        resumen.append({
            "bus_id": bus, "sensor": sensor, "nombre": nombre, "modelo": modelo,
            "tipo": tipo, "como": TIPOS[tipo],
            "veces": len(lista), "cada_horas": round(horas / len(lista), 2),
            "duracion_s": round(sum((e.fin - e.inicio).total_seconds() for e in lista)),
            "ultima": max(e.fin for e in lista),
            "causa": causa,
        })
    resumen.sort(key=lambda r: (-r["veces"], r["bus_id"]))

    funcion = []
    por_tipo = Counter((a["bus_id"], a["tipo"]) for a in alertas if a["tipo"] in FUNCIONES)
    for (bus, tipo), n in sorted(por_tipo.items(), key=lambda x: -x[1]):
        funcion.append({"bus_id": bus, "tipo": tipo, "como": FUNCIONES[tipo], "veces": n,
                        "cada_horas": round(horas / n, 2)})

    serie = [{"t": t, "aperturas": int(v[0]), "agua_l": litros(v[1])} for t, v in sorted(serie_total.items())]
    recientes = sorted(episodios, key=lambda e: e.inicio, reverse=True)[:100]
    return {
        "desde": desde, "hasta": hasta, "bucket_s": bucket_s, "tanque_l": tanque_l,
        "unidades": unidades, "serie": serie, "fallas": resumen, "funcion": funcion,
        "episodios": [e.a_dict() for e in recientes],
    }
