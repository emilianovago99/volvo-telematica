"""Punto de entrada FastAPI: REST /api, WebSocket /ws/live y suscriptor MQTT en segundo plano."""

import asyncio
import contextlib
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import asyncpg
from fastapi import FastAPI, WebSocket, WebSocketDisconnect

from app.alerts.rules import AlertEngine
from app.api.audit_middleware import audit_request
from app.api.auth import router as auth_router
from app.api.routes import router
from app.config import get_settings
from app.db import repository
from app.db.audit import AuditEvent, insert_audit
from app.db.pool import Database
from app.mqtt.consumer import run_consumer
from app.security.auth import AuthService
from app.security.replay import ReplayGuard
from app.ws.manager import ConnectionManager


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings = get_settings()
    logging.basicConfig(level=settings.log_level, format="%(asctime)s %(levelname)s %(name)s %(message)s")

    app.state.auth = AuthService(settings)
    app.state.ws = ConnectionManager(app.state.auth)
    app.state.replay_guard = ReplayGuard(max_skew_s=settings.max_clock_skew_s)
    app.state.alerts = AlertEngine()
    app.state.db = await Database.connect(settings)

    # Anti-replay tras reinicio: sin esto, un mensaje capturado antes del reinicio volvería a aceptarse.
    last_seq = await repository.load_last_seq_per_bus(app.state.db)
    for bus_id, seq in last_seq.items():
        app.state.replay_guard.seed(bus_id, seq)
    logging.getLogger(__name__).info("Anti-replay sembrado para %d unidades", len(last_seq))

    consumer = asyncio.create_task(
        run_consumer(settings, app.state.replay_guard, app.state.ws, app.state.db, app.state.alerts),
        name="mqtt-consumer",
    )
    try:
        yield
    finally:
        consumer.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await consumer
        if app.state.db is not None:
            await app.state.db.close()


app = FastAPI(
    title="Volvo Telemática — Backend",
    version="0.1.0",
    lifespan=lifespan,
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)
app.middleware("http")(audit_request)
app.include_router(router)
app.include_router(auth_router)


@app.websocket("/ws/live")
async def ws_live(websocket: WebSocket) -> None:
    manager: ConnectionManager = websocket.app.state.ws
    auth: AuthService = websocket.app.state.auth
    token = websocket.cookies.get("volvo_session")
    session = auth.session(token)
    db = getattr(websocket.app.state, "db", None)
    if db is None:
        logging.getLogger(__name__).error("Auditoría no disponible para WebSocket")
        await websocket.close(code=1011)
        return
    event = AuditEvent("CONNECT", "/ws/live", session.principal if session else None)
    if not token or websocket.headers.get("origin") != auth.settings.public_origin or not session:
        event.estado = 403
        try:
            await insert_audit(db.writer, event)
        except (OSError, asyncpg.PostgresError, TimeoutError):
            logging.getLogger(__name__).exception("No se pudo auditar el rechazo WebSocket")
            await websocket.close(code=1011)
            return
        await websocket.close(code=1008)
        return
    async def audit_connect() -> None:
        await insert_audit(db.writer, event)

    try:
        connected = await manager.connect(websocket, token, before_accept=audit_connect)
    except (OSError, asyncpg.PostgresError, TimeoutError):
        logging.getLogger(__name__).exception("No se pudo auditar la conexión WebSocket")
        await websocket.close(code=1011)
        return
    if not connected:
        event.estado = 503
        try:
            await insert_audit(db.writer, event)
        except (OSError, asyncpg.PostgresError, TimeoutError):
            logging.getLogger(__name__).exception("No se pudo auditar el rechazo WebSocket")
    if not token or websocket.headers.get("origin") != auth.settings.public_origin or not auth.session(token):
        await websocket.close(code=1008)
        return
    if not await manager.connect(websocket, token):
        return
    try:
        while True:
            try:
                await asyncio.wait_for(websocket.receive_text(), timeout=5)
            except TimeoutError:
                if not auth.session(token):
                    await websocket.close(code=1008)
                    return
    except WebSocketDisconnect:
        pass
    finally:
        await manager.disconnect(websocket)
