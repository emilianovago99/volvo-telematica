"""Calibración del nivel de agua (wc_nivel_pct) por unidad, en el servidor.

El HC-SR04 mide distancia; el equipo la convierte a % con su propia escala (100 − 1.93 × cm). En la demo el
sensor queda 6 cm arriba del tanque: vacío = 11 cm (llega 78.8) y lleno = 6 cm (llegaría 88.4). Mientras se
corrige en el equipo, aquí se re-escala con esos dos puntos, en la escala que MANDA el equipo:

    APP_CALIBRACION_NIVEL="VOLVO-9800-01=78.8:88.4"     (unidad=vacío:lleno, varias separadas por coma)

    nivel real = (valor recibido − vacío) / (lleno − vacío) × 100, limitado a 0–100.

Una lectura muy por debajo del punto "vacío" (más de MARGEN puntos) no es agua: es el sensor sin eco o fuera
de rango (manda 0). Se omite ese sensor en la lectura, como pide el contrato para un sensor caído, en vez de
mostrar "vacío" y disparar la alerta de nivel bajo.

Se aplica después de verificar la firma (el mensaje firmado no se altera; solo lo que se guarda y se muestra).
"""

import logging
from functools import lru_cache

from app.contracts import Sensores, TelemetryMessage

logger = logging.getLogger(__name__)

MARGEN = 10.0
Calibracion = dict[str, tuple[float, float]]


@lru_cache(maxsize=8)  # se lee de la configuración en cada mensaje
def leer(raw: str) -> Calibracion:
    """"BUS=vacío:lleno,BUS2=…" → {bus: (vacío, lleno)}. Entradas inválidas se ignoran con aviso en el log."""
    out: Calibracion = {}
    for parte in (raw or "").split(","):
        parte = parte.strip()
        if not parte:
            continue
        try:
            bus, puntos = parte.split("=", 1)
            vacio, lleno = (float(x) for x in puntos.split(":", 1))
        except ValueError:
            logger.warning("Calibración de nivel inválida, se ignora: %r", parte[:60])
            continue
        if not (0 <= vacio <= 100 and 0 <= lleno <= 100) or abs(lleno - vacio) < 1:
            logger.warning("Calibración de nivel fuera de rango, se ignora: %s", bus.strip())
            continue
        out[bus.strip()] = (vacio, lleno)
    return out


def nivel(valor: float, vacio: float, lleno: float) -> float | None:
    """Nivel real en %, o None si la lectura no es válida (sensor sin eco)."""
    sube = lleno > vacio
    if (valor < vacio - MARGEN) if sube else (valor > vacio + MARGEN):
        return None
    pct = (valor - vacio) / (lleno - vacio) * 100
    return round(min(100.0, max(0.0, pct)), 1)


def aplicar(msg: TelemetryMessage, cal: Calibracion) -> TelemetryMessage:
    puntos = cal.get(msg.bus_id)
    crudo = msg.sensores.wc_nivel_pct
    if puntos is None or crudo is None:
        return msg
    datos = msg.sensores.model_dump(exclude_none=True)
    real = nivel(float(crudo), *puntos)
    if real is None:
        datos.pop("wc_nivel_pct")
        if not datos:  # era el único sensor: se guarda como vacío antes que perder la lectura
            datos["wc_nivel_pct"] = 0.0
    else:
        datos["wc_nivel_pct"] = real
    return msg.model_copy(update={"sensores": Sensores(**datos)})
