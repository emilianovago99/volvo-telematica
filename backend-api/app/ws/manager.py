"""Difusión de eventos en vivo a los navegadores conectados a /ws/live."""

import asyncio
import logging
from collections.abc import Awaitable, Callable

from fastapi import WebSocket, WebSocketDisconnect

from app.contracts import LiveEnvelope
from app.security.auth import AuthService

logger = logging.getLogger(__name__)


class ConnectionManager:
    def __init__(self, auth: AuthService, max_clients: int = 50) -> None:
        self._auth = auth
        self._clients: dict[WebSocket, str] = {}
        self._max = max_clients
        self._lock = asyncio.Lock()

    async def connect(
        self, ws: WebSocket, token: str, before_accept: Callable[[], Awaitable[None]] | None = None,
    ) -> bool:
    async def connect(self, ws: WebSocket, token: str) -> bool:
        async with self._lock:
            if len(self._clients) >= self._max:
                await ws.close(code=1013)  # try again later
                return False
            if before_accept is not None:
                await before_accept()
            await ws.accept()
            self._clients[ws] = token
            return True

    async def disconnect(self, ws: WebSocket) -> None:
        async with self._lock:
            self._clients.pop(ws, None)

    async def broadcast(self, event: LiveEnvelope) -> None:
        # exclude_none: los sensores no instalados no viajan como null (minimización y menos tráfico).
        text = event.model_dump_json(exclude_none=True)
        text = event.model_dump_json()
        for ws, token in list(self._clients.items()):
            session = self._auth.session(token)
            if not session:
                try:
                    await ws.close(code=1008)
                except (WebSocketDisconnect, RuntimeError, OSError):
                    logger.debug("Cliente desconectado antes de cerrar su sesión")
                await self.disconnect(ws)
                continue
            # Los eventos de seguridad pueden traer identificadores y detalles controlados por un atacante:
            # solo los ve el técnico (la UI los muestra como texto escapado, nunca como HTML).
            if event.type == "security_event":
                if session.principal.role != "tecnico":
                    continue
            elif event.type == "empresa":
                if not any(e.id == event.data.id for e in session.principal.empresas):
                    continue
            elif event.data.bus_id not in session.principal.buses:
            # Security events may contain attacker-controlled identifiers and details.
            if event.type == "security_event" or event.data.bus_id not in session.principal.buses:
                continue
            try:
                await ws.send_text(text)
            except (WebSocketDisconnect, RuntimeError, OSError):
                logger.debug("Cliente desconectado durante la difusión")
                await self.disconnect(ws)
