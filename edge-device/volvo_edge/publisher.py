"""Publicador de telemetría: lee sensores, firma (HMAC-SHA256) y publica por MQTTS con mTLS.

Uso:  python -m volvo_edge.publisher   (configuración por variables EDGE_*; ver README.md)

EDGE_FMS agrega el bloque `vehiculo` con datos del FMS Gateway (solo escucha):
  (vacío)    sin FMS (por defecto)
  simulado   recorrido simulado, decodificado con el mismo código que las tramas reales
  can0       interfaz SocketCAN conectada al FMS Gateway; debe estar en listen-only
"""

import asyncio
import json
import logging
import os
import secrets
import ssl
import time
from datetime import UTC, datetime
from pathlib import Path

import aiomqtt

from volvo_edge import fms
from volvo_edge.sensors import SensorSource, SimulatedSensors
from volvo_edge.seq_store import SeqStore
from volvo_edge.signing import compute_signature

logger = logging.getLogger("volvo_edge")

BUS_ID = os.environ.get("EDGE_BUS_ID", "VOLVO-9800-01")
BROKER_HOST = os.environ.get("EDGE_BROKER_HOST", "localhost")
BROKER_PORT = int(os.environ.get("EDGE_BROKER_PORT", "8883"))
CRED_DIR = Path(os.environ.get("EDGE_CRED_DIR", "/etc/volvo-edge"))
STATE_DIR = Path(os.environ.get("EDGE_STATE_DIR", "/var/lib/volvo-edge"))
INTERVAL_S = float(os.environ.get("EDGE_INTERVAL_S", "5"))
FMS = os.environ.get("EDGE_FMS", "").strip()


def build_message(bus_id: str, seq: int, lectura: dict, key: bytes, vehiculo: dict | None = None) -> dict:
    msg = {
        "bus_id": bus_id,
        "seq": seq,
        "timestamp": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "nonce": secrets.token_hex(16),
        "sensores": lectura,
    }
    if vehiculo:  # sin datos del FMS el bloque se omite (el contrato no admite null ni bloque vacío)
        msg["vehiculo"] = vehiculo
    msg["signature"] = compute_signature(msg, key)  # la firma cubre también el bloque del FMS
    return msg


class FuenteFms:
    """Datos del FMS Gateway para cada mensaje, según EDGE_FMS."""

    def __init__(self, modo: str) -> None:
        self.estado = fms.EstadoFms()
        self._simulado = fms.FmsSimulado() if modo == "simulado" else None
        self._inicio = time.monotonic()
        if modo and self._simulado is None:
            fms.LectorCan(modo, self.estado).iniciar()

    def bloque(self) -> dict | None:
        if self._simulado is not None:
            fms.alimentar(self.estado, self._simulado.tramas(time.monotonic() - self._inicio))
        return self.estado.bloque()


def tls_context() -> ssl.SSLContext:
    ctx = ssl.create_default_context(ssl.Purpose.SERVER_AUTH, cafile=str(CRED_DIR / "ca.crt"))
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    ctx.load_cert_chain(str(CRED_DIR / "client.crt"), str(CRED_DIR / "client.key"))
    return ctx


async def run(source: SensorSource, fuente_fms: FuenteFms | None = None) -> None:
    key = bytes.fromhex((CRED_DIR / "hmac.key").read_text().strip())
    seq = SeqStore(STATE_DIR / "seq")
    topic = f"volvo/buses/{BUS_ID}/telemetry"
    # TODO(edge): buffer local cifrado (store-and-forward) cuando no haya conectividad.
    while True:
        try:
            async with aiomqtt.Client(
                BROKER_HOST, BROKER_PORT, identifier=BUS_ID, tls_context=tls_context()
            ) as c:
                logger.info("Conectado a %s:%s como %s", BROKER_HOST, BROKER_PORT, BUS_ID)
                while True:
                    vehiculo = fuente_fms.bloque() if fuente_fms else None
                    msg = build_message(BUS_ID, seq.next(), source.read().as_payload(), key, vehiculo)
                    await c.publish(topic, json.dumps(msg, separators=(",", ":")), qos=1)
                    await asyncio.sleep(INTERVAL_S)
        except aiomqtt.MqttError as exc:
            logger.warning("MQTT: %s; reintento en 5 s", exc)
            await asyncio.sleep(5)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    asyncio.run(run(SimulatedSensors(), FuenteFms(FMS) if FMS else None))
