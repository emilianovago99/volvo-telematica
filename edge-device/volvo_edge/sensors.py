"""Lectura de sensores INDEPENDIENTES Y NO INTRUSIVOS (sin conexión al bus CAN ni OBD del autobús).

En el Arduino UNO Q el microcontrolador (STM32) lee los sensores físicos y los entrega al lado Linux
(Debian) vía el puente MCU<->MPU. Este módulo define la interfaz; la implementación real
es tarea del equipo Edge.

Catálogo de sensores (docs/sensores-configurables.md): cada unidad envía SOLO los que tiene instalados,
configurados con la variable EDGE_SENSORES. Por defecto, los tres del prototipo.
"""

import os
import random
from dataclasses import asdict, dataclass
from typing import Protocol

#: Catálogo cerrado; debe coincidir con shared/contracts/telemetry.schema.json.
CATALOGO: tuple[str, ...] = (
    "ac_temp_c",                  # sonda DS18B20 en la salida del difusor de A/C
    "wc_nivel_pct",               # ultrasónico sobre el tanque del sanitario
    "wc_puerta_abierta",          # reed switch magnético en la puerta del WC
    "luz_interior_lux",           # BH1750 en el plafón
    "cabina_temp_c",              # sensor ambiental (p. ej. SHT31) en cabina
    "cabina_humedad_pct",         # mismo SHT31
    "cabina_co2_ppm",             # NDIR (p. ej. SCD41)
    "wc_agua_pct",                # nivel del tanque de agua limpia del lavabo
    "extintor_presion_ok",        # contacto del manómetro del extintor
    "salida_emergencia_abierta",  # reed switch en la escotilla de emergencia
)

#: Sensores que lleva el prototipo actual.
PROTOTIPO: tuple[str, ...] = ("ac_temp_c", "wc_nivel_pct", "wc_puerta_abierta")


def sensores_habilitados(valor: str | None = None) -> tuple[str, ...]:
    """Lee EDGE_SENSORES (lista separada por comas). Falla al arrancar si hay claves fuera del catálogo."""
    raw = os.environ.get("EDGE_SENSORES") if valor is None else valor
    if not raw or not raw.strip():
        return PROTOTIPO
    nombres = tuple(dict.fromkeys(n.strip() for n in raw.split(",") if n.strip()))
    desconocidos = [n for n in nombres if n not in CATALOGO]
    if desconocidos:
        raise ValueError(f"EDGE_SENSORES contiene sensores fuera del catálogo: {', '.join(desconocidos)}")
    if not nombres:
        raise ValueError("EDGE_SENSORES no habilita ningún sensor")
    return nombres


@dataclass(frozen=True)
class Lectura:
    """Una lectura. Los sensores no instalados quedan en None y NO se envían."""

    ac_temp_c: float | None = None
    wc_nivel_pct: float | None = None
    wc_puerta_abierta: bool | None = None
    luz_interior_lux: float | None = None
    cabina_temp_c: float | None = None
    cabina_humedad_pct: float | None = None
    cabina_co2_ppm: float | None = None
    wc_agua_pct: float | None = None
    extintor_presion_ok: bool | None = None
    salida_emergencia_abierta: bool | None = None

    def as_payload(self) -> dict:
        payload = {k: v for k, v in asdict(self).items() if v is not None}
        if not payload:
            raise ValueError("lectura vacía: ningún sensor reportó valor")
        return payload


class SensorSource(Protocol):
    def read(self) -> Lectura: ...


class SimulatedSensors:
    """Fuente simulada para desarrollo sin hardware; genera solo los sensores habilitados."""

    def __init__(self, habilitados: tuple[str, ...] | None = None) -> None:
        self.habilitados = habilitados if habilitados is not None else sensores_habilitados()

    def read(self) -> Lectura:
        # Valores de simulación (random no criptográfico a propósito).
        valores: dict[str, float | bool] = {
            "ac_temp_c": round(random.uniform(19.0, 26.0), 1),  # noqa: S311
            "wc_nivel_pct": round(random.uniform(10.0, 95.0), 1),  # noqa: S311
            "wc_puerta_abierta": random.random() < 0.1,  # noqa: S311
            "luz_interior_lux": float(random.randint(150, 600)),  # noqa: S311
            "cabina_temp_c": round(random.uniform(20.0, 27.0), 1),  # noqa: S311
            "cabina_humedad_pct": round(random.uniform(35.0, 65.0), 1),  # noqa: S311
            "cabina_co2_ppm": float(random.randint(450, 1400)),  # noqa: S311
            "wc_agua_pct": round(random.uniform(10.0, 95.0), 1),  # noqa: S311
            "extintor_presion_ok": random.random() > 0.02,  # noqa: S311
            "salida_emergencia_abierta": random.random() < 0.02,  # noqa: S311
        }
        return Lectura(**{k: v for k, v in valores.items() if k in self.habilitados})


class McuBridgeSensors:
    """TODO(edge): leer del MCU STM32 del UNO Q a través del puente RPC/serial (solo los habilitados)."""

    def read(self) -> Lectura:
        raise NotImplementedError
