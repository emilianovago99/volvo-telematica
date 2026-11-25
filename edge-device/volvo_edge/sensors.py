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
    """Fuente simulada para desarrollo sin hardware; genera solo los sensores habilitados.

    Con estado, para que la vista Ingeniería tenga algo real que medir:
      - la puerta del WC se abre por ratos; cada uso gasta 1-3 % del tanque de agua limpia, que se recarga
        al bajar del 15 %;
      - el A/C se mantiene cerca de 22 °C y de vez en cuando se sale de rango (falla de función);
      - con `fallas=True` (EDGE_SIM_FALLAS, activado por defecto) mete fallas típicas de los sensores reales:
        DS18B20 en 85.0 °C (reinicio), saltos de temperatura, sensor que deja de reportar unos segundos y
        ecos falsos del HC-SR04.
    """

    def __init__(self, habilitados: tuple[str, ...] | None = None, fallas: bool | None = None) -> None:
        self.habilitados = habilitados if habilitados is not None else sensores_habilitados()
        self.fallas = fallas if fallas is not None else os.environ.get("EDGE_SIM_FALLAS", "1") != "0"
        self._ac = 22.0
        self._ac_falla = 0      # lecturas que le quedan a una excursión del A/C fuera de rango
        self._nivel = 80.0
        self._recarga = 0       # lecturas de recarga pendientes
        self._puerta = 0        # lecturas que le quedan abierta
        self._consumo = 0.0     # agua por gastar del uso en curso
        self._sin_ac = 0        # lecturas sin DS18B20

    def _paso(self) -> None:
        r = random.random  # noqa: S311 (simulación, no criptografía)
        # Puerta y uso del sanitario
        if self._puerta > 0:
            self._puerta -= 1
        elif r() < 0.004:  # ~60 usos al día
            self._puerta = random.randint(2, 6)  # noqa: S311
            self._consumo += random.uniform(1.0, 3.0)  # noqa: S311
        # Agua: se gasta mientras alguien usa el baño; se recarga en dos pasos al bajar del 15 %
        if self._recarga > 0:
            self._nivel = min(95.0, self._nivel + 40)
            self._recarga -= 1
        elif self._consumo > 0:
            gasto = min(self._consumo, random.uniform(0.5, 1.2))  # noqa: S311
            self._nivel -= gasto
            self._consumo -= gasto
        if self._nivel < 15 and self._recarga == 0:
            self._recarga = 2
        # A/C: deriva lenta; a veces se sale de rango un minuto
        if self._ac_falla > 0:
            self._ac_falla -= 1
            objetivo = 30.5
        else:
            objetivo = 22.0
            if r() < 0.0004:  # ~7 veces al día
                self._ac_falla = 12
        self._ac += (objetivo - self._ac) * 0.3 + random.uniform(-0.15, 0.15)  # noqa: S311

    def read(self) -> Lectura:
        self._paso()
        r = random.random  # noqa: S311
        ac: float | None = round(self._ac, 1)
        nivel = round(self._nivel, 1)
        if self.fallas:
            if self._sin_ac > 0:
                self._sin_ac -= 1
                ac = None
            elif r() < 0.0003:
                self._sin_ac = random.randint(3, 8)  # noqa: S311
            elif r() < 0.0004:
                ac = 85.0          # valor de encendido del DS18B20: se reinició
            elif r() < 0.0003:
                ac = round(self._ac + random.choice((-1, 1)) * random.uniform(9, 14), 1)  # noqa: S311
            if r() < 0.002:
                eco = random.choice((-1, 1)) * random.uniform(20, 40)  # noqa: S311
                nivel = round(min(100.0, max(0.0, nivel + eco)), 1)
        valores: dict[str, float | bool | None] = {
            "ac_temp_c": ac,
            "wc_nivel_pct": nivel,
            "wc_puerta_abierta": self._puerta > 0,
            "luz_interior_lux": float(random.randint(150, 600)),  # noqa: S311
            "cabina_temp_c": round(random.uniform(20.0, 27.0), 1),  # noqa: S311
            "cabina_humedad_pct": round(random.uniform(35.0, 65.0), 1),  # noqa: S311
            "cabina_co2_ppm": float(random.randint(450, 1400)),  # noqa: S311
            "wc_agua_pct": round(random.uniform(10.0, 95.0), 1),  # noqa: S311
            "extintor_presion_ok": random.random() > 0.02,  # noqa: S311
            "salida_emergencia_abierta": random.random() < 0.02,  # noqa: S311
        }
        lectura = {k: v for k, v in valores.items() if k in self.habilitados and v is not None}
        if not lectura:  # el único sensor habilitado "falló": se manda igual para no dejar huecos
            lectura = {k: v for k, v in valores.items() if k in self.habilitados and k != "ac_temp_c"} or {
                "ac_temp_c": round(self._ac, 1)}
        return Lectura(**lectura)


class McuBridgeSensors:
    """TODO(edge): leer del MCU STM32 del UNO Q a través del puente RPC/serial (solo los habilitados)."""

    def read(self) -> Lectura:
        raise NotImplementedError
