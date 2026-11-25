"""Suscriptor MQTT interno (mTLS hacia mqtt-broker:8883)."""

import asyncio
import logging
import ssl
from collections.abc import Callable
from datetime import UTC, datetime

import aiomqtt
import asyncpg

from app import calibracion
from app.alerts.rules import AlertEngine
from app.config import Settings
from app.contracts import AlertEvent, LiveEnvelope, SecurityEvent, TelemetryEvent, TelemetryMessage
from app.db import repository
from app.db.pool import Database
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


async def _report(
    event: SecurityEvent,
    ws: ConnectionManager,
    db: Database | None,
    avisar: Callable[[SecurityEvent], None] | None = None,
) -> None:
    """Bitácora de seguridad: log estructurado + BD (append-only) + técnicos conectados (+ aviso push)."""
    log_event(event)
    if db is not None:
        try:
            await repository.insert_security_event(db, event)
        except (OSError, asyncpg.PostgresError) as exc:
            logger.error("No se pudo persistir el evento de seguridad (%s)", type(exc).__name__)
    await ws.broadcast(LiveEnvelope(type="security_event", data=event))
    if avisar is not None:
        avisar(event)  # solo encola


async def _persist(msg: TelemetryMessage, topic: str, db: Database | None) -> MessageRejected | None:
    """Guarda la lectura. Devuelve un rechazo si la BD la descarta por motivos de seguridad."""
    if db is None:
        return None
    try:
        await repository.insert_telemetry(db, msg)
    except asyncpg.UniqueViolationError:
        # Última línea de defensa anti-replay: el estado en memoria no lo detectó (p. ej. tras un reinicio).
        return MessageRejected("replay_seq", msg.bus_id, {"seq": msg.seq, "origen": "bd"})
    except asyncpg.ForeignKeyViolationError:
        # La unidad tiene clave HMAC pero no está dada de alta en telematica.buses.
        return MessageRejected("bus_no_registrado", msg.bus_id)
    return None


async def handle_message(
    topic: str,
    raw: bytes,
    s: Settings,
    guard: ReplayGuard,
    ws: ConnectionManager,
    db: Database | None = None,
    alerts: AlertEngine | None = None,
    notificar: Callable[[AlertEvent], None] | None = None,
    seguridad: Callable[[SecurityEvent], None] | None = None,
    visto: Callable[[str, int, datetime], None] | None = None,
) -> None:
    try:
        msg = validate_message(topic, raw, s.device_keys, guard, s.max_payload_bytes)
    except MessageRejected as exc:
        await _report(build_event(exc, topic), ws, db, seguridad)
        return
    msg = calibracion.aplicar(msg, calibracion.leer(getattr(s, "calibracion_nivel", "")))

    try:
        rejected = await _persist(msg, topic, db)
    except (OSError, asyncpg.PostgresError) as exc:
        # BD caída: no se avanza el anti-replay ni se difunde algo que no quedó registrado.
        logger.error("No se pudo persistir la lectura %s#%d (%s)", msg.bus_id, msg.seq, type(exc).__name__)
        return
    if rejected is not None:
        await _report(build_event(rejected, topic), ws, db, seguridad)
        return

    guard.commit(msg.bus_id, msg.seq, msg.nonce)
    if visto is not None:
        visto(msg.bus_id, msg.seq, datetime.now(UTC))
    await ws.broadcast(
        LiveEnvelope(
            type="telemetry",
            data=TelemetryEvent(
                bus_id=msg.bus_id, seq=msg.seq, timestamp=msg.timestamp,
                received_at=datetime.now(UTC), sensores=msg.sensores, vehiculo=msg.vehiculo,
            ),
        )
    )

    if alerts is None:
        return
    for alert in alerts.evaluate(msg):
        if db is not None:
            try:
                await repository.insert_alert(db, alert)
            except (OSError, asyncpg.PostgresError) as exc:
                logger.error("No se pudo persistir la alerta %s (%s)", alert.tipo, type(exc).__name__)
        await ws.broadcast(LiveEnvelope(type="alert", data=alert))
        if notificar is not None:
            notificar(alert)  # solo encola: el envío push corre aparte y no frena la recepción


async def run_consumer(
    s: Settings,
    guard: ReplayGuard,
    ws: ConnectionManager,
    db: Database | None = None,
    alerts: AlertEngine | None = None,
    notificar: Callable[[AlertEvent], None] | None = None,
    seguridad: Callable[[SecurityEvent], None] | None = None,
    visto: Callable[[str, int, datetime], None] | None = None,
) -> None:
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
                    await handle_message(
                        message.topic.value, payload, s, guard, ws, db, alerts, notificar, seguridad, visto,
                    )
        except aiomqtt.MqttError as exc:
            logger.warning("Conexión MQTT perdida (%s); reintento en %ss", exc, backoff)
            await asyncio.sleep(backoff)
            backoff = min(backoff * 2, 30)
