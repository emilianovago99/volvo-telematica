"""Suscriptor MQTT interno (mTLS hacia mqtt-broker:8883)."""

import asyncio
import logging
import ssl
from datetime import UTC, datetime

import aiomqtt

from app.config import Settings
from app.contracts import LiveEnvelope, TelemetryEvent
from app.security.audit import build_event, log_event
from app.security.pipeline import MessageRejected, validate_message
from app.security.replay import ReplayGuard
from app.ws.manager import ConnectionManager

logger = logging.getLogger(__name__)


def build_tls_context(s: Settings) -> ssl.SSLContext:
    ctx = ssl.create_default_context(ssl.Purpose.SERVER_AUTH, cafile=str(s.mqtt_ca_file))
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    ctx.load_cert_chain(certfile=str(s.mqtt_cert_file), keyfile=str(s.mqtt_key_file))
    return ctx  # check_hostname=True: el certificado del broker debe tener SAN DNS:mqtt-broker


async def handle_message(
    topic: str, raw: bytes, s: Settings, guard: ReplayGuard, ws: ConnectionManager, db=None
) -> None:
    try:
        msg = validate_message(topic, raw, s.device_keys, guard, s.max_payload_bytes)
    except MessageRejected as exc:
        event = build_event(exc, topic)
        log_event(event)
        # TODO(backend): await repository.insert_security_event(db, event)
        await ws.broadcast(LiveEnvelope(type="security_event", data=event))
        return

    # TODO(backend): await repository.insert_telemetry(db, msg)  -> solo después de persistir se hace commit
    guard.commit(msg.bus_id, msg.seq, msg.nonce)
    await ws.broadcast(
        LiveEnvelope(
            type="telemetry",
            data=TelemetryEvent(
                bus_id=msg.bus_id, seq=msg.seq, timestamp=msg.timestamp,
                received_at=datetime.now(UTC), sensores=msg.sensores,
            ),
        )
    )
    # TODO(backend): alerts.rules.evaluate(msg) -> insert_alert + broadcast(type="alert")


async def run_consumer(s: Settings, guard: ReplayGuard, ws: ConnectionManager, db=None) -> None:
    tls = build_tls_context(s)
    backoff = 1
    while True:
        try:
            async with aiomqtt.Client(
                hostname=s.mqtt_host, port=s.mqtt_port, identifier=s.mqtt_client_id, tls_context=tls,
            ) as client:
                await client.subscribe(s.mqtt_topic, qos=1)
                logger.info("Suscrito a %s", s.mqtt_topic)
                backoff = 1
                async for message in client.messages:
                    payload = message.payload if isinstance(message.payload, bytes) else b""
                    await handle_message(message.topic.value, payload, s, guard, ws, db)
        except aiomqtt.MqttError as exc:
            logger.warning("Conexión MQTT perdida (%s); reintento en %ss", exc, backoff)
            await asyncio.sleep(backoff)
            backoff = min(backoff * 2, 30)
