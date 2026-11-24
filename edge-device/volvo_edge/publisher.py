"""Publicador de telemetría: lee sensores, firma (HMAC-SHA256) y publica por MQTTS con mTLS.

Uso:  python -m volvo_edge.publisher   (configuración por variables EDGE_*; ver README.md)
"""

import asyncio
import json
import logging
import os
import secrets
import ssl
from datetime import UTC, datetime
from pathlib import Path

import aiomqtt

from volvo_edge.sensors import McuBridgeSensors, SensorSource, SimulatedSensors
from volvo_edge.seq_store import SeqStore
from volvo_edge.signing import compute_signature

logger = logging.getLogger("volvo_edge")

BUS_ID = os.environ.get("EDGE_BUS_ID", "VOLVO-9800-01")
BROKER_HOST = os.environ.get("EDGE_BROKER_HOST", "localhost")
BROKER_PORT = int(os.environ.get("EDGE_BROKER_PORT", "8883"))
CRED_DIR = Path(os.environ.get("EDGE_CRED_DIR", "/etc/volvo-edge"))
STATE_DIR = Path(os.environ.get("EDGE_STATE_DIR", "/var/lib/volvo-edge"))
INTERVAL_S = float(os.environ.get("EDGE_INTERVAL_S", "5"))
SENSOR_SOURCE = os.environ.get("EDGE_SENSOR_SOURCE", "simulated")


def create_sensor_source(mode: str | None = None) -> SensorSource:
    """Crea la fuente de sensores según EDGE_SENSOR_SOURCE (`simulated` o `mcu`)."""
    selected = (os.environ.get("EDGE_SENSOR_SOURCE", "simulated") if mode is None else mode).strip().lower()
    if selected == "simulated":
        return SimulatedSensors()
    if selected == "mcu":
        return McuBridgeSensors()
    raise ValueError(f"EDGE_SENSOR_SOURCE inválido: {selected!r} (valores válidos: 'simulated', 'mcu')")


def build_message(bus_id: str, seq: int, lectura: dict, key: bytes) -> dict:
    msg = {
        "bus_id": bus_id,
        "seq": seq,
        "timestamp": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "nonce": secrets.token_hex(16),
        "sensores": lectura,
    }
    msg["signature"] = compute_signature(msg, key)
    return msg


def tls_context() -> ssl.SSLContext:
    ctx = ssl.create_default_context(ssl.Purpose.SERVER_AUTH, cafile=str(CRED_DIR / "ca.crt"))
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    ctx.load_cert_chain(str(CRED_DIR / "client.crt"), str(CRED_DIR / "client.key"))
    return ctx


async def run(source: SensorSource) -> None:
    key = bytes.fromhex((CRED_DIR / "hmac.key").read_text().strip())
    seq = SeqStore(STATE_DIR / "seq")
    topic = f"volvo/buses/{BUS_ID}/telemetry"
    # Nota: no se reenvían lecturas acumuladas tras una caída porque el backend exige
    # |now - timestamp| <= 30 s (`fuera_de_ventana`). Al reconectar se toma una lectura fresca.
    while True:
        try:
            async with aiomqtt.Client(
                BROKER_HOST, BROKER_PORT, identifier=BUS_ID, tls_context=tls_context()
            ) as c:
                logger.info("Conectado a %s:%s como %s", BROKER_HOST, BROKER_PORT, BUS_ID)
                while True:
                    try:
                        lectura = (await asyncio.to_thread(source.read)).as_payload()
                    except Exception as exc:
                        logger.warning("Error leyendo sensores: %s; reintento en %ss", exc, INTERVAL_S)
                        await asyncio.sleep(INTERVAL_S)
                        continue
                    # Se obtiene `seq` y se firma justo antes de publicar para garantizar timestamp fresco.
                    msg = build_message(BUS_ID, seq.next(), lectura, key)
                    await c.publish(topic, json.dumps(msg, separators=(",", ":")), qos=1)
                    await asyncio.sleep(INTERVAL_S)
        except (aiomqtt.MqttError, OSError) as exc:
            logger.warning("MQTT: %s; reintento en 5 s", exc)
            await asyncio.sleep(5)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    asyncio.run(run(create_sensor_source()))
