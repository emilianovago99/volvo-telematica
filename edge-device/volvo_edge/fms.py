"""Lectura del FMS Gateway de Volvo (ACEA Bus FMS v4, tramas SAE J1939) en SOLO ESCUCHA.

El FMS Gateway es la salida CAN que Volvo pone para telemática de terceros: entrega una copia filtrada de
la red del autobús y no deja pasar nada hacia adentro. Aun así, este módulo NUNCA transmite:

- `LectorCan` no tiene ningún método de envío y se niega a arrancar si la interfaz no está en
  `listen-only` (ver `verificar_solo_escucha`).
- En el hardware, el TXD del transceptor no se conecta y su pin S va en modo silencio (docs/conexion-can.md).

Los datos del FMS no sustituyen a los sensores de carrocería: sirven para darles contexto (¿la unidad va en
movimiento?, ¿el motor está encendido?) y para el desgaste (horas de motor, kilómetros).

Las mismas funciones `codificar_*` alimentan al simulador (tools/fms_simulador.py y EDGE_FMS=simulado), así
que la demo sin autobús pasa por el decodificador real.
"""

from __future__ import annotations

import logging
import math
import subprocess
import threading
import time
from collections.abc import Callable, Iterable

logger = logging.getLogger(__name__)

# PGN (Parameter Group Number) del estándar FMS que leemos. Todos son PDU2 (PF >= 240): difusión general.
PGN_EEC1 = 61444   # 0xF004 Electronic Engine Controller 1: régimen del motor
PGN_DC1 = 65102    # 0xFE4E Door Control 1 (Bus FMS): posición de puertas
PGN_VDHR = 65217   # 0xFEC1 High Resolution Vehicle Distance: odómetro
PGN_HOURS = 65253  # 0xFEE5 Engine Hours
PGN_CCVS = 65265   # 0xFEF1 Cruise Control / Vehicle Speed: velocidad
PGN_AMB = 65269    # 0xFEF5 Ambient Conditions: temperatura exterior
PGNS: tuple[int, ...] = (PGN_EEC1, PGN_DC1, PGN_VDHR, PGN_HOURS, PGN_CCVS, PGN_AMB)

#: Rangos plausibles; deben coincidir con `vehiculo` en shared/contracts/telemetry.schema.json.
#: Un valor fuera de rango NO se envía (rechazaría el mensaje completo, sensores incluidos).
RANGOS: dict[str, tuple[float, float]] = {
    "velocidad_kmh": (0, 200),
    "motor_rpm": (0, 5000),
    "odometro_km": (0, 10_000_000),
    "motor_horas": (0, 1_000_000),
    "temp_exterior_c": (-50, 80),
}
DECIMALES = {"velocidad_kmh": 2, "motor_rpm": 1, "odometro_km": 3, "motor_horas": 2, "temp_exterior_c": 2}

#: Un dato que no se ha vuelto a recibir en este tiempo se considera viejo y se omite.
VIGENCIA_S = 10.0

Valor = float | bool


# ------------------------------------------------------------------------------------------ J1939

def pgn_de(can_id: int) -> int:
    """PGN de un identificador extendido de 29 bits (prioridad 3 | DP/EDP 2 | PF 8 | PS 8 | origen 8)."""
    pf = (can_id >> 16) & 0xFF
    p = (can_id >> 8) & 0x3FFFF
    return p if pf >= 240 else p & 0x3FF00  # PDU1: PS es la dirección destino, no forma parte del PGN


def id_j1939(pgn: int, prioridad: int = 6, origen: int = 0x00) -> int:
    return ((prioridad & 0x7) << 26) | ((pgn & 0x3FFFF) << 8) | (origen & 0xFF)


def _u(data: bytes, inicio: int, n: int) -> int | None:
    """Entero sin signo little-endian; None si falta o viene marcado como error / no disponible (>= 0xFB…)."""
    if len(data) < inicio + n:
        return None
    v = int.from_bytes(data[inicio : inicio + n], "little")
    return None if v >= 0xFB << (8 * (n - 1)) else v


def decodificar(can_id: int, data: bytes) -> dict[str, Valor]:
    """Campos del bloque `vehiculo` que trae una trama (vacío si no es de las que leemos o no trae datos)."""
    pgn = pgn_de(can_id)
    out: dict[str, Valor] = {}
    if pgn == PGN_CCVS and (v := _u(data, 1, 2)) is not None:
        out["velocidad_kmh"] = v / 256
    elif pgn == PGN_EEC1 and (v := _u(data, 3, 2)) is not None:
        out["motor_rpm"] = v * 0.125
    elif pgn == PGN_VDHR and (v := _u(data, 0, 4)) is not None:
        out["odometro_km"] = v * 5 / 1000
    elif pgn == PGN_HOURS and (v := _u(data, 0, 4)) is not None:
        out["motor_horas"] = v * 0.05
    elif pgn == PGN_AMB and (v := _u(data, 3, 2)) is not None:
        out["temp_exterior_c"] = v * 0.03125 - 273
    elif pgn == PGN_DC1 and data:
        posicion = data[0] & 0x0F  # 0 = al menos una abierta · 1 = cerrando la última · 2 = todas cerradas
        if posicion in (0, 1, 2):
            out["puertas_abiertas"] = posicion != 2
    return out


# ----------------------------------------------------------------------- Codificación (simulador)

def _trama(
    pgn: int, colocar: Callable[[bytearray], None], prioridad: int = 6, origen: int = 0x00
) -> tuple[int, bytes]:
    data = bytearray(b"\xff" * 8)  # lo no usado va como "no disponible"
    colocar(data)
    return id_j1939(pgn, prioridad, origen), bytes(data)


def _put(data: bytearray, inicio: int, n: int, valor: float) -> None:
    data[inicio : inicio + n] = max(0, round(valor)).to_bytes(n, "little")


def codificar_velocidad(kmh: float) -> tuple[int, bytes]:
    return _trama(PGN_CCVS, lambda d: _put(d, 1, 2, kmh * 256))


def codificar_rpm(rpm: float) -> tuple[int, bytes]:
    return _trama(PGN_EEC1, lambda d: _put(d, 3, 2, rpm / 0.125), prioridad=3)


def codificar_puertas(posicion: int) -> tuple[int, bytes]:
    def colocar(d: bytearray) -> None:
        d[0] = 0xF0 | (posicion & 0x0F)
    return _trama(PGN_DC1, colocar, origen=0x21)  # 0x21: controlador de carrocería


def codificar_odometro(km: float) -> tuple[int, bytes]:
    return _trama(PGN_VDHR, lambda d: _put(d, 0, 4, km * 1000 / 5), origen=0xEE)  # 0xEE: tacógrafo


def codificar_horas(horas: float) -> tuple[int, bytes]:
    return _trama(PGN_HOURS, lambda d: _put(d, 0, 4, horas / 0.05))


def codificar_temp_exterior(celsius: float) -> tuple[int, bytes]:
    return _trama(PGN_AMB, lambda d: _put(d, 3, 2, (celsius + 273) / 0.03125))


# ----------------------------------------------------------------------------- Estado vigente

class EstadoFms:
    """Último valor de cada dato y cuándo llegó. Seguro entre hilos (el lector CAN corre aparte)."""

    def __init__(self, vigencia_s: float = VIGENCIA_S, reloj: Callable[[], float] = time.monotonic) -> None:
        self._vigencia = vigencia_s
        self._reloj = reloj
        self._datos: dict[str, tuple[Valor, float]] = {}
        self._lock = threading.Lock()

    def actualizar(self, can_id: int, data: bytes) -> None:
        campos = decodificar(can_id, data)
        if not campos:
            return
        ahora = self._reloj()
        with self._lock:
            for k, v in campos.items():
                self._datos[k] = (v, ahora)

    def bloque(self) -> dict[str, Valor] | None:
        """Bloque `vehiculo` listo para el mensaje: solo datos vigentes y dentro de rango; None si no hay."""
        ahora = self._reloj()
        with self._lock:
            vigentes = {k: v for k, (v, t) in self._datos.items() if ahora - t <= self._vigencia}
        out: dict[str, Valor] = {}
        for k, v in vigentes.items():
            if isinstance(v, bool):
                out[k] = v
                continue
            lo, hi = RANGOS[k]
            if not (math.isfinite(v) and lo <= v <= hi):
                logger.warning("FMS: %s=%s fuera de rango [%s, %s]; no se envía", k, v, lo, hi)
                continue
            out[k] = round(v, DECIMALES[k])
        return out or None


# ------------------------------------------------------------------------------- Simulador

class FmsSimulado:
    """Recorrido urbano de 120 s que se repite: parada con puertas abiertas, arranque, crucero y frenado.

    Genera las tramas que mandaría el FMS Gateway en el instante `t` (segundos desde el arranque).
    """

    CICLO_S = 120.0

    def __init__(self, odometro_km: float = 184_250.0, motor_horas: float = 12_345.6) -> None:
        self._odometro = odometro_km
        self._horas = motor_horas
        self._t_prev: float | None = None

    @staticmethod
    def perfil(t: float) -> tuple[float, float, int]:
        """(velocidad km/h, rpm, posición de puertas) en el segundo `t` del ciclo."""
        c = t % FmsSimulado.CICLO_S
        if c < 15:
            return 0.0, 650.0, 0                                   # parada: subiendo pasaje
        if c < 20:
            return 0.0, 650.0, 1 if c < 17 else 2                  # cerrando puertas
        if c < 40:
            f = (c - 20) / 20
            return 60 * f, 900 + 800 * f, 2                        # arranque
        if c < 90:
            return 60 + 3 * math.sin(c / 4), 1500 + 60 * math.sin(c / 3), 2  # crucero
        if c < 110:
            f = (c - 90) / 20
            return 60 * (1 - f), 1200 - 550 * f, 2                 # frenado
        return 0.0, 650.0, 2                                       # detenido, puertas cerradas

    def tramas(self, t: float) -> list[tuple[int, bytes]]:
        kmh, rpm, puertas = self.perfil(t)
        if self._t_prev is not None and t > self._t_prev:
            dt = t - self._t_prev
            self._odometro += kmh * dt / 3600
            self._horas += dt / 3600 if rpm > 0 else 0
        self._t_prev = t
        temp = 24 + 4 * math.sin(2 * math.pi * t / 600)
        return [
            codificar_velocidad(kmh),
            codificar_rpm(rpm),
            codificar_puertas(puertas),
            codificar_odometro(self._odometro),
            codificar_horas(self._horas),
            codificar_temp_exterior(temp),
        ]


# ------------------------------------------------------------------------------- Lector CAN real

def verificar_solo_escucha(canal: str, ejecutar: Callable[[list[str]], str] | None = None) -> bool:
    """True si la interfaz SocketCAN está en LISTEN-ONLY (o es virtual, `vcan`, para pruebas sin hardware).

    Una interfaz CAN normal confirma (ACK) cada trama que recibe, es decir, escribe en el bus. En
    listen-only no escribe nada. Se configura con:
        sudo ip link set can0 up type can bitrate 250000 listen-only on
    """
    def _ip(cmd: list[str]) -> str:
        return subprocess.run(cmd, capture_output=True, text=True, check=True, timeout=5).stdout  # noqa: S603

    try:
        salida = (ejecutar or _ip)(["ip", "-details", "link", "show", canal])
    except (OSError, subprocess.SubprocessError):
        return False
    if "vcan" in salida.split():
        return True
    return "LISTEN-ONLY" in salida


class LectorCan:
    """Lee el FMS Gateway por SocketCAN en un hilo aparte y actualiza `estado`. No tiene método de envío."""

    def __init__(self, canal: str, estado: EstadoFms, interfaz: str = "socketcan") -> None:
        self.canal = canal
        self.estado = estado
        self.interfaz = interfaz
        self._hilo: threading.Thread | None = None

    def iniciar(self) -> None:
        if self.interfaz == "socketcan" and not verificar_solo_escucha(self.canal):
            raise RuntimeError(
                f"{self.canal} no está en modo listen-only; por seguridad no se lee el FMS. "
                f"Configúralo con: sudo ip link set {self.canal} up type can bitrate 250000 listen-only on"
            )
        self._hilo = threading.Thread(target=self._bucle, name="fms-can", daemon=True)
        self._hilo.start()

    def _bucle(self) -> None:
        import can  # python-can: solo se necesita en la unidad con FMS

        filtros = [{"can_id": p << 8, "can_mask": 0x3FFFF00, "extended": True} for p in PGNS]
        espera = 1.0
        while True:
            try:
                with can.Bus(channel=self.canal, interface=self.interfaz, can_filters=filtros) as bus:
                    logger.info("FMS: leyendo %s en solo escucha", self.canal)
                    espera = 1.0
                    for m in bus:
                        if m.is_extended_id and not m.is_error_frame and not m.is_remote_frame:
                            self.estado.actualizar(m.arbitration_id, bytes(m.data))
            except (OSError, can.CanError) as exc:
                logger.warning("FMS: %s; reintento en %.0f s", exc, espera)
                time.sleep(espera)
                espera = min(espera * 2, 30)


def alimentar(estado: EstadoFms, tramas: Iterable[tuple[int, bytes]]) -> None:
    for can_id, data in tramas:
        estado.actualizar(can_id, data)
