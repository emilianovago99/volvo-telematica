"""Auditoría de acciones de la aplicación; no almacena cookies, tokens ni cuerpos arbitrarios."""

import json
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

import asyncpg

from app.db.pool import Database
from app.security.auth import Principal


@dataclass
class AuditEvent:
    accion: str
    recurso: str
    principal: Principal | None
    estado: int = 200
    detalle: dict[str, Any] = field(default_factory=dict)


async def insert_audit(target: asyncpg.Connection | asyncpg.Pool, event: AuditEvent) -> None:
    principal = event.principal
    await target.execute(
        "INSERT INTO telematica.auditoria (sujeto, usuario, rol, accion, recurso, estado, detalle) "
        "VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)",
        principal.subject if principal else None,
        principal.username if principal else None,
        principal.role if principal else None,
        event.accion, event.recurso, event.estado, json.dumps(event.detalle, ensure_ascii=False),
    )


async def list_audit(
    db: Database,
    desde: datetime | None,
    hasta: datetime | None,
    usuario: str | None,
    accion: str | None,
    recurso: str | None,
    resultado: str | None,
    antes_id: int | None,
    limite: int,
) -> list[dict[str, Any]]:
    rows = await db.reader.fetch(
        """
        SELECT id, ocurrido_en, sujeto, usuario, rol, accion, recurso, estado, detalle
        FROM telematica.auditoria
        WHERE ($1::timestamptz IS NULL OR ocurrido_en >= $1)
          AND ($2::timestamptz IS NULL OR ocurrido_en <= $2)
          AND ($3::text IS NULL OR usuario = $3)
          AND ($4::text IS NULL OR accion = $4)
          AND ($5::text IS NULL OR strpos(recurso, $5) > 0)
          AND ($6::text IS NULL OR ($6 = 'exito' AND estado < 400) OR ($6 = 'fallo' AND estado >= 400))
          AND ($7::bigint IS NULL OR id < $7)
        ORDER BY id DESC LIMIT $8
        """,
        desde, hasta, usuario, accion, recurso, resultado, antes_id, limite,
    )
    return [{**dict(row), "detalle": json.loads(row["detalle"]) if isinstance(row["detalle"], str)
             else row["detalle"]} for row in rows]
