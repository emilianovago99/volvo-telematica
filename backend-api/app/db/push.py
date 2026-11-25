"""Suscripciones push (telematica.push_suscripciones). Usa el pool de escritura del backend."""

from dataclasses import dataclass

from app.db.pool import Database

MAX_POR_USUARIO = 10  # navegadores/dispositivos por cuenta


@dataclass(frozen=True)
class Suscripcion:
    sujeto: str
    rol: str
    endpoint: str
    p256dh: str
    auth: str


class LimiteSuscripciones(Exception):
    pass


async def guardar(db: Database, s: Suscripcion) -> None:
    """Alta o actualización por endpoint (un navegador = una suscripción)."""
    async with db.writer.acquire() as con, con.transaction():
        existe = await con.fetchval(
            "SELECT 1 FROM telematica.push_suscripciones WHERE endpoint = $1 AND sujeto = $2",
            s.endpoint, s.sujeto,
        )
        if not existe:
            total = await con.fetchval(
                "SELECT count(*) FROM telematica.push_suscripciones WHERE sujeto = $1", s.sujeto,
            )
            if total >= MAX_POR_USUARIO:
                raise LimiteSuscripciones
        await con.execute(
            """
            INSERT INTO telematica.push_suscripciones (sujeto, rol, endpoint, p256dh, auth)
            VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT (endpoint) DO UPDATE
               SET sujeto = EXCLUDED.sujeto, rol = EXCLUDED.rol, p256dh = EXCLUDED.p256dh,
                   auth = EXCLUDED.auth, actualizada_en = now()
            """,
            s.sujeto, s.rol, s.endpoint, s.p256dh, s.auth,
        )


async def borrar(db: Database, sujeto: str, endpoint: str) -> bool:
    """Baja de una suscripción propia (no se pueden borrar las de otros usuarios)."""
    resultado = await db.writer.execute(
        "DELETE FROM telematica.push_suscripciones WHERE sujeto = $1 AND endpoint = $2", sujeto, endpoint,
    )
    return resultado.endswith(" 1")


async def borrar_endpoint(db: Database, endpoint: str) -> None:
    """Limpieza de una suscripción que el servicio push dio por vencida (404/410)."""
    await db.writer.execute("DELETE FROM telematica.push_suscripciones WHERE endpoint = $1", endpoint)


async def todas(db: Database) -> list[Suscripcion]:
    filas = await db.writer.fetch(
        "SELECT sujeto, rol, endpoint, p256dh, auth FROM telematica.push_suscripciones ORDER BY id",
    )
    return [Suscripcion(**dict(f)) for f in filas]


async def de_usuario(db: Database, sujeto: str) -> list[Suscripcion]:
    filas = await db.writer.fetch(
        "SELECT sujeto, rol, endpoint, p256dh, auth FROM telematica.push_suscripciones WHERE sujeto = $1",
        sujeto,
    )
    return [Suscripcion(**dict(f)) for f in filas]
