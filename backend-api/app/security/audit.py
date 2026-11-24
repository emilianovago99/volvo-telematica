"""Registro de eventos de seguridad: log estructurado (stdout) + BD + WebSocket."""

import json
import logging
from datetime import UTC, datetime

from app.contracts import SecurityEvent
from app.security.pipeline import MessageRejected

logger = logging.getLogger("security")


def build_event(exc: MessageRejected, topic: str | None) -> SecurityEvent:
    return SecurityEvent(
        tipo=exc.code,
        severidad=exc.severity,
        bus_id=exc.bus_id,
        topico=topic,
        ocurrido_en=datetime.now(UTC),
        detalle=exc.detail,
    )


def log_event(event: SecurityEvent) -> None:
    # JSON en una línea: fácil de enviar a un SIEM / journald. Nunca incluir claves ni el payload completo.
    logger.warning(json.dumps({"security_event": event.model_dump(mode="json")}, ensure_ascii=False))
