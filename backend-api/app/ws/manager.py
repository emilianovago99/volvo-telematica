"""Difusión de eventos en vivo a los navegadores conectados a /ws/live."""

import asyncio
import logging

from fastapi import WebSocket

from app.contracts import LiveEnvelope

logger = logging.getLogger(__name__)


class ConnectionManager:
    def __init__(self, max_clients: int = 50) -> None:
        self._clients: set[WebSocket] = set()
        self._max = max_clients
        self._lock = asyncio.Lock()

    async def connect(self, ws: WebSocket) -> bool:
        async with self._lock:
            if len(self._clients) >= self._max:
                await ws.close(code=1013)  # try again later
                return False
            await ws.accept()
            self._clients.add(ws)
            return True

    async def disconnect(self, ws: WebSocket) -> None:
        async with self._lock:
            self._clients.discard(ws)

    async def broadcast(self, event: LiveEnvelope) -> None:
        text = event.model_dump_json()
        for ws in list(self._clients):
            try:
                await ws.send_text(text)
            except Exception:  # noqa: BLE001 — un cliente caído no debe tumbar la difusión
                await self.disconnect(ws)
