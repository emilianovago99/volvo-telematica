"""Inicio y cierre de sesión para la demostración."""

import logging
import secrets
from typing import Literal

import asyncpg

import httpx
import jwt
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, RedirectResponse, Response

from app.db.audit import insert_audit
from app.security import permisos
from app.security.auth import AuthService, LoginError, LoginErrorCode
from app.security.auth import AuthService

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/auth")


@router.get("/login")
async def login(request: Request) -> RedirectResponse:
    auth: AuthService = request.app.state.auth
    state, url = auth.begin_login()
    response = RedirectResponse(url, status_code=302)
    response.set_cookie(
        "volvo_login_state", state, max_age=300, secure=True, httponly=True,
        samesite="lax", path="/api/auth/callback",
    )
    response.headers["Cache-Control"] = "no-store"
    return response


def _login_failed(code: LoginErrorCode | Literal["cancelado"]) -> RedirectResponse:
    """Regresa al dashboard con un código fijo (el dashboard muestra el mensaje) en vez de un JSON."""
    response = RedirectResponse(f"/?error={code}", status_code=303)
    response.delete_cookie(
        "volvo_login_state", path="/api/auth/callback", secure=True, httponly=True, samesite="lax",
    )
    response.headers["Cache-Control"] = "no-store"
    return response


@router.get("/callback")
async def callback(request: Request, state: str = "", code: str = "", error: str = "") -> RedirectResponse:
    auth: AuthService = request.app.state.auth
    cookie_state = request.cookies.get("volvo_login_state", "")
    if error:
        # Keycloak regresa sin código (p. ej. access_denied si el usuario cancela).
        logger.info("Inicio de sesión cancelado por el proveedor de identidad: %s", error[:64])
        return _login_failed("cancelado")
    if not state or not code or not secrets.compare_digest(state, cookie_state):
        return _login_failed("sesion_vencida")
    try:
        token = await auth.finish_login(state, code)
    except LoginError as exc:
        logger.warning("Inicio de sesión rechazado: %s", exc.code)
        return _login_failed(exc.code)
    except (httpx.HTTPError, jwt.InvalidTokenError, ValueError, KeyError, TypeError) as exc:
        logger.warning("Inicio de sesión rechazado: %s", type(exc).__name__)
        return _login_failed("no_autorizado")
    session = auth.session(token)
    if session is None:
        raise HTTPException(status_code=403, detail="Sesión vencida")
    request.state.audit_event.principal = session.principal
    request.state.audit_login_token = token
@router.get("/callback")
async def callback(request: Request, state: str = "", code: str = "") -> RedirectResponse:
    auth: AuthService = request.app.state.auth
    cookie_state = request.cookies.get("volvo_login_state", "")
    if not state or not code or not secrets.compare_digest(state, cookie_state):
        raise HTTPException(status_code=400, detail="Solicitud de inicio de sesión inválida")
    try:
        token = await auth.finish_login(state, code)
    except (httpx.HTTPError, jwt.InvalidTokenError, ValueError, KeyError, TypeError) as exc:
        logger.warning("Inicio de sesión rechazado: %s", type(exc).__name__)
        raise HTTPException(status_code=403, detail="No fue posible autorizar la cuenta") from exc
    response = RedirectResponse("/", status_code=303)
    response.delete_cookie(
        "volvo_login_state", path="/api/auth/callback", secure=True, httponly=True, samesite="lax",
    )
    response.set_cookie(
        "volvo_session", token, max_age=auth.settings.session_lifetime_s,
        secure=True, httponly=True, samesite="lax", path="/",
    )
    response.headers["Cache-Control"] = "no-store"
    return response


@router.get("/me")
async def me(request: Request) -> JSONResponse:
    auth: AuthService = request.app.state.auth
    session = auth.session(request.cookies.get("volvo_session"))
    if not session:
        raise HTTPException(status_code=401, detail="Sesión requerida")
    # Permisos de vista vigentes: el dashboard consulta /me cada 15 s, así un cambio llega sin recargar.
    try:
        vigentes = await permisos.efectivos(getattr(request.app.state, "db", None), session.principal)
    except (OSError, asyncpg.PostgresError) as exc:
        logger.warning("Permisos no disponibles (%s); se usan los por defecto", type(exc).__name__)
        rol = session.principal.role
        vigentes = permisos.TODO if rol == "tecnico" else permisos.por_defecto(rol)
    return JSONResponse({
        "username": session.principal.username,
        "role": session.principal.role,
        "buses": sorted(session.principal.buses),
        "empresas": [
            {"id": e.id, "nombre": e.nombre, "buses": list(e.buses)} for e in session.principal.empresas
        ],
        "permisos": vigentes.a_dict(),
        "otorga": list(permisos.roles_otorgables(session.principal)),
    }, headers={"Cache-Control": "no-store"})


@router.post("/logout", status_code=204)
async def logout(request: Request) -> Response:
    auth: AuthService = request.app.state.auth
    if request.headers.get("origin") != auth.settings.public_origin:
        raise HTTPException(status_code=403, detail="Origen inválido")
    request.state.audit_event.estado = 204
    try:
        await insert_audit(request.app.state.db.writer, request.state.audit_event)
    except (OSError, asyncpg.PostgresError, TimeoutError) as exc:
        logger.exception("No se pudo auditar el cierre de sesión")
        raise HTTPException(status_code=503, detail="Auditoría no disponible") from exc
    request.state.audit_saved = True
    auth.logout(request.cookies.get("volvo_session"))
    response = Response(status_code=204)
    response.delete_cookie("volvo_session", path="/", secure=True, httponly=True, samesite="lax")
    response.headers["Cache-Control"] = "no-store"
    return response
