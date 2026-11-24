"""Lectura de sensores INDEPENDIENTES Y NO INTRUSIVOS (sin conexión al bus CAN ni OBD del autobús).

En el Arduino UNO Q el microcontrolador (STM32) lee los sensores físicos y los entrega al lado Linux
(Debian) vía el puente MCU<->MPU (serial).

Catálogo de sensores (docs/sensores-configurables.md): cada unidad envía SOLO los que tiene instalados,
configurados con la variable EDGE_SENSORES. Por defecto, los tres del prototipo.
"""

import logging
import math
import os
import random
from collections.abc import Callable
from dataclasses import asdict, dataclass
from typing import Any, Protocol

import serial

logger = logging.getLogger("volvo_edge.sensors")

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

#: Rangos permitidos por shared/contracts/telemetry.schema.json para el prototipo.
AC_TEMP_MIN_C = -40.0
AC_TEMP_MAX_C = 85.0
WC_NIVEL_MIN_PCT = 0.0
WC_NIVEL_MAX_PCT = 100.0

DEFAULT_SERIAL_PORT = "/dev/ttyHS1"
DEFAULT_SERIAL_BAUD = 115200
DEFAULT_SERIAL_TIMEOUT_S = 2.0
FRAME_PREFIX = "VOLVO"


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


def compute_frame_checksum(body: str) -> str:
    """Calcula el checksum XOR de 8 bits (2 dígitos hex en mayúsculas) sobre el cuerpo de la trama."""
    acc = 0
    for b in body.encode("ascii"):
        acc ^= b
    return f"{acc:02X}"


def _parse_bool(raw: str) -> bool | None:
    token = raw.strip().lower()
    if token in ("true", "1"):
        return True
    if token in ("false", "0"):
        return False
    return None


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


def parse_serial_frame(raw_line: str, habilitados: tuple[str, ...] = PROTOTIPO) -> Lectura | None:
    """Parsea y valida una trama serial `$VOLVO,<temp>,<nivel>,<puerta>*<CHECKSUM_HEX>`.

    Devuelve `None` (registrando advertencia) si la trama está corrupta, el checksum XOR no
    coincide o algún valor queda fuera de los rangos de `shared/contracts/telemetry.schema.json`.
    """
    line = raw_line.strip()
    if not line:
        return None
    if not line.startswith("$") or "*" not in line:
        logger.warning("Trama serial malformada (delimitadores inválidos): %r", line)
        return None

    payload_part, sep, checksum_part = line[1:].rpartition("*")
    if not sep or not payload_part or len(checksum_part) != 2:
        logger.warning("Trama serial malformada (checksum ausente o longitud inválida): %r", line)
        return None

    try:
        expected = compute_frame_checksum(payload_part)
        int(checksum_part, 16)
    except (UnicodeEncodeError, ValueError):
        logger.warning("Trama serial con caracteres no ASCII o checksum no hexadecimal: %r", line)
        return None

    if checksum_part.upper() != expected:
        logger.warning(
            "Checksum XOR inválido: recibido=%s esperado=%s trama=%r",
            checksum_part.upper(),
            expected,
            line,
        )
        return None

    parts = payload_part.split(",")
    if len(parts) != 4 or parts[0] != FRAME_PREFIX:
        logger.warning("Trama serial con cabecera o número de campos inválido: %r", line)
        return None

    _, raw_temp, raw_nivel, raw_puerta = parts

    try:
        ac_temp = float(raw_temp)
        wc_nivel = float(raw_nivel)
    except ValueError:
        logger.warning("Trama serial con valores numéricos inválidos: %r", line)
        return None

    if not math.isfinite(ac_temp) or not (AC_TEMP_MIN_C <= ac_temp <= AC_TEMP_MAX_C):
        logger.warning("Valor ac_temp_c fuera de rango [%s, %s]: %s", AC_TEMP_MIN_C, AC_TEMP_MAX_C, ac_temp)
        return None

    if not math.isfinite(wc_nivel) or not (WC_NIVEL_MIN_PCT <= wc_nivel <= WC_NIVEL_MAX_PCT):
        logger.warning(
            "Valor wc_nivel_pct fuera de rango [%s, %s]: %s",
            WC_NIVEL_MIN_PCT,
            WC_NIVEL_MAX_PCT,
            wc_nivel,
        )
        return None

    wc_puerta = _parse_bool(raw_puerta)
    if wc_puerta is None:
        logger.warning("Valor wc_puerta_abierta inválido (se esperaba true/false): %r", raw_puerta)
        return None

    valores: dict[str, float | bool] = {
        "ac_temp_c": round(ac_temp, 2),
        "wc_nivel_pct": round(wc_nivel, 2),
        "wc_puerta_abierta": wc_puerta,
    }
    filtrados = {k: v for k, v in valores.items() if k in habilitados}
    if not filtrados:
        logger.warning("Ningún sensor de la trama MCU coincide con EDGE_SENSORES=%s", habilitados)
        return None
    return Lectura(**filtrados)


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
    """Lee tramas seriales `$VOLVO,<temp>,<nivel>,<puerta>*<CHECKSUM_HEX>` del MCU STM32."""

    def __init__(
        self,
        port: str | None = None,
        baudrate: int | None = None,
        timeout_s: float | None = None,
        habilitados: tuple[str, ...] | None = None,
        max_attempts: int = 10,
        serial_factory: Callable[..., Any] | None = None,
    ) -> None:
        self.port = port or os.environ.get("EDGE_SERIAL_PORT", DEFAULT_SERIAL_PORT)
        self.baudrate = (
            baudrate
            if baudrate is not None
            else int(os.environ.get("EDGE_SERIAL_BAUD", str(DEFAULT_SERIAL_BAUD)))
        )
        self.timeout_s = (
            timeout_s
            if timeout_s is not None
            else float(os.environ.get("EDGE_SERIAL_TIMEOUT_S", str(DEFAULT_SERIAL_TIMEOUT_S)))
        )
        self.habilitados = habilitados if habilitados is not None else sensores_habilitados()
        self.max_attempts = max(1, max_attempts)
        self._serial_factory = serial_factory or serial.Serial
        self._conn: Any | None = None

    def _ensure_open(self) -> Any:
        if self._conn is None or not getattr(self._conn, "is_open", True):
            self._conn = self._serial_factory(
                port=self.port,
                baudrate=self.baudrate,
                timeout=self.timeout_s,
            )
            logger.info("Puerto serial abierto: %s @ %d baudios", self.port, self.baudrate)
        return self._conn

    def close(self) -> None:
        if self._conn is not None:
            try:
                self._conn.close()
            finally:
                self._conn = None

    def read(self) -> Lectura:
        """Lee del puerto serial hasta obtener una trama válida o agotar `max_attempts`."""
        conn = self._ensure_open()
        # Descarta tramas acumuladas en el buffer de entrada para leer el dato más reciente.
        reset_buf = getattr(conn, "reset_input_buffer", None)
        if callable(reset_buf):
            try:
                reset_buf()
            except serial.SerialException:
                self.close()
                raise

        for _ in range(self.max_attempts):
            try:
                raw = conn.readline()
            except serial.SerialException:
                self.close()
                raise
            if not raw:
                continue
            line = raw.decode("ascii", errors="replace") if isinstance(raw, (bytes, bytearray)) else str(raw)
            lectura = parse_serial_frame(line, self.habilitados)
            if lectura is not None:
                return lectura

        raise RuntimeError(
            f"No se recibió una trama serial válida de {self.port} tras {self.max_attempts} intentos"
        )
