"""Dos pools separados = dos credenciales con privilegios distintos (menor privilegio)."""

import asyncio
import logging
from dataclasses import dataclass

import asyncpg

from app.config import Settings

logger = logging.getLogger(__name__)


@dataclass
class Database:
    writer: asyncpg.Pool   # telemetry_writer: solo INSERT
    reader: asyncpg.Pool   # dashboard_reader: solo SELECT

    @classmethod
    async def connect(cls, s: Settings, attempts: int = 10) -> "Database":
        for i in range(1, attempts + 1):
            try:
                writer = await asyncpg.create_pool(
                    host=s.db_host, port=s.db_port, database=s.db_name,
                    user=s.db_writer_user, password=s.db_writer_password, min_size=1, max_size=5,
                )
                reader = await asyncpg.create_pool(
                    host=s.db_host, port=s.db_port, database=s.db_name,
                    user=s.db_reader_user, password=s.db_reader_password, min_size=1, max_size=5,
                )
                return cls(writer=writer, reader=reader)
            except (OSError, asyncpg.PostgresError) as exc:
                logger.warning("BD no disponible (intento %d/%d): %s", i, attempts, type(exc).__name__)
                await asyncio.sleep(min(2 * i, 15))
        raise RuntimeError("No fue posible conectar a la base de datos")

    async def close(self) -> None:
        await self.writer.close()
        await self.reader.close()
