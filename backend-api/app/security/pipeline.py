"""Pipeline de validación de un mensaje MQTT entrante (orden definido en shared/contracts/README.md §4)."""

import json
from collections.abc import Mapping
from datetime import datetime

from pydantic import ValidationError

from app.contracts import TelemetryMessage, bus_id_from_topic
from app.security.replay import ReplayGuard, ReplayRejected
from app.security.signing import verify_signature

# Severidad asociada a cada código de rechazo (se usa en la bitácora de seguridad)
SEVERITY = {
    "payload_malformado": "advertencia",
    "esquema_invalido": "advertencia",
    "topico_no_coincide": "critica",
    "bus_desconocido": "critica",
    "firma_invalida": "critica",
    "fuera_de_ventana": "advertencia",
    "replay_seq": "critica",
    "replay_nonce": "critica",
    "bus_no_registrado": "critica",  # detectado al persistir (FK a telematica.buses)
}


class MessageRejected(Exception):
    def __init__(self, code: str, bus_id: str | None = None, detail: dict | None = None) -> None:
        super().__init__(code)
        self.code = code
        self.severity = SEVERITY.get(code, "advertencia")
        self.bus_id = bus_id
        self.detail = detail or {}


def validate_message(
    topic: str,
    raw: bytes,
    device_keys: Mapping[str, bytes],
    replay_guard: ReplayGuard,
    max_payload_bytes: int = 4096,
    now: datetime | None = None,
) -> TelemetryMessage:
    """Devuelve el mensaje validado o lanza MessageRejected. No hace commit del estado anti-replay."""
    topic_bus = bus_id_from_topic(topic)

    # 1. Tamaño + JSON
    if len(raw) > max_payload_bytes:
        raise MessageRejected("payload_malformado", topic_bus, {"bytes": len(raw)})
    try:
        payload = json.loads(raw)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise MessageRejected("payload_malformado", topic_bus, {"error": type(exc).__name__}) from None
    if not isinstance(payload, dict):
        raise MessageRejected("payload_malformado", topic_bus)

    # 2. Esquema
    try:
        msg = TelemetryMessage.model_validate(payload)
    except ValidationError as exc:
        fields = sorted({".".join(map(str, e["loc"])) for e in exc.errors()})
        raise MessageRejected("esquema_invalido", topic_bus, {"campos": fields}) from None

    # 3. Coherencia tópico/payload (el broker ya ató tópico <-> certificado)
    if topic_bus is None or topic_bus != msg.bus_id:
        raise MessageRejected("topico_no_coincide", topic_bus, {"payload_bus_id": msg.bus_id})

    # 4. Clave del bus
    key = device_keys.get(msg.bus_id)
    if key is None:
        raise MessageRejected("bus_desconocido", msg.bus_id)

    # 5. Firma (sobre el JSON recibido, no sobre el modelo)
    if not verify_signature(payload, key):
        raise MessageRejected("firma_invalida", msg.bus_id, {"seq": msg.seq})

    # 6-8. Frescura y anti-replay
    try:
        replay_guard.check(msg.bus_id, msg.seq, msg.timestamp, msg.nonce, now=now)
    except ReplayRejected as exc:
        raise MessageRejected(exc.code, msg.bus_id, exc.detail) from None

    return msg
