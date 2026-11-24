"""Acceso a datos. ESQUELETO: firmas definidas, implementación pendiente (ver docs/backlog-inicial.md)."""

from app.contracts import AlertEvent, SecurityEvent, TelemetryMessage
from app.db.pool import Database


async def insert_telemetry(db: Database, msg: TelemetryMessage) -> None:
    """INSERT en telematica.telemetria con el pool writer. UNIQUE(bus_id, seq) rechaza duplicados."""
    raise NotImplementedError  # TODO(backend): implementar


async def insert_alert(db: Database, alert: AlertEvent) -> None:
    raise NotImplementedError  # TODO(backend): implementar


async def insert_security_event(db: Database, event: SecurityEvent) -> None:
    raise NotImplementedError  # TODO(backend): implementar


async def load_last_seq_per_bus(db: Database) -> dict[str, int]:
    """SELECT bus_id, max(seq) ... con el pool reader. Siembra ReplayGuard al arrancar."""
    raise NotImplementedError  # TODO(backend): implementar
