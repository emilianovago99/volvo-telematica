"""Registro de solicitudes HTTP, sin copiar datos de autenticación ni cuerpos."""

import logging

import asyncpg
from fastapi import Request
from fastapi.responses import JSONResponse, Response
from starlette.middleware.base import RequestResponseEndpoint

from app.db.audit import AuditEvent, insert_audit

logger = logging.getLogger(__name__)
SAFE_QUERY = {"desde", "hasta", "horas", "limite", "bus_id"}


async def audit_request(request: Request, call_next: RequestResponseEndpoint) -> Response:
    if not request.url.path.startswith("/api/") or request.url.path == "/api/health":
        return await call_next(request)

    db = getattr(request.app.state, "db", None)
    if db is None:
        logger.error("Auditoría no disponible: no hay conexión a la base de datos")
        return JSONResponse({"detail": "Auditoría no disponible"}, status_code=503)

    auth = request.app.state.auth
    session = auth.session(request.cookies.get("volvo_session"))
    params = {key: value[:128] for key, value in request.query_params.multi_items() if key in SAFE_QUERY}
    event = AuditEvent(
        accion=request.method[:16],
        recurso=request.url.path[:512],
        principal=session.principal if session else None,
        detalle={"parametros": params} if params else {},
    )
    request.state.audit_event = event
    request.state.audit_saved = False
    response = None
    try:
        response = await call_next(request)
    finally:
        if not request.state.audit_saved:
            event.estado = response.status_code if response is not None else 500
            try:
                await insert_audit(db.writer, event)
            except (OSError, asyncpg.PostgresError, TimeoutError):
                logger.exception("No se pudo guardar la auditoría de %s %s", event.accion, event.recurso)
                login_token = getattr(request.state, "audit_login_token", None)
                if login_token:
                    auth.logout(login_token)
                if response is not None:
                    response = JSONResponse({"detail": "Auditoría no disponible"}, status_code=503)
    return response
