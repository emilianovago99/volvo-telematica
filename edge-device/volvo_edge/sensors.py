"""Lectura de sensores INDEPENDIENTES Y NO INTRUSIVOS (sin conexión al bus CAN ni OBD del autobús).

En el Arduino UNO Q el microcontrolador (STM32) lee los sensores físicos y los entrega al lado Linux
(Debian) vía el puente MCU<->MPU. Este módulo define la interfaz; la implementación real
es tarea del equipo Edge.
"""

import random
from dataclasses import asdict, dataclass
from typing import Protocol


@dataclass(frozen=True)
class Lectura:
    ac_temp_c: float          # p.ej. sonda DS18B20 en la salida del difusor de A/C
    wc_nivel_pct: float       # p.ej. ultrasónico sobre el tanque del sanitario
    wc_puerta_abierta: bool   # p.ej. reed switch magnético en la puerta del WC
    luz_interior_lux: float   # p.ej. BH1750 en el plafón

    def as_payload(self) -> dict:
        return asdict(self)


class SensorSource(Protocol):
    def read(self) -> Lectura: ...


class SimulatedSensors:
    """Fuente simulada para desarrollo sin hardware."""

    def read(self) -> Lectura:
        return Lectura(
            ac_temp_c=round(random.uniform(19.0, 26.0), 1),        # noqa: S311 — simulación, no cripto
            wc_nivel_pct=round(random.uniform(10.0, 95.0), 1),     # noqa: S311
            wc_puerta_abierta=random.random() < 0.1,               # noqa: S311
            luz_interior_lux=float(random.randint(150, 600)),      # noqa: S311
        )


class McuBridgeSensors:
    """TODO(edge): leer del MCU STM32 del UNO Q a través del puente RPC/serial."""

    def read(self) -> Lectura:
        raise NotImplementedError
