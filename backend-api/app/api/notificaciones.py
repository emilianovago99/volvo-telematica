"""Suscripción del navegador a notificaciones push (docs/notificaciones.md).

  GET    /api/notificaciones           → si aplican al rol, clave pública VAPID y si este usuario ya tiene
                                         navegadores suscritos.
  POST   /api/notificaciones/suscripcion → alta del navegador actual (PushSubscription.toJSON()).
  DELETE /api/notificaciones/suscripcion → baja del navegador actual.
  POST   /api/notificaciones/prueba    → notificación de prueba a los navegadores propios.
  POST   /api/notificaciones/correo-prueba → (técnico) correo de prueba a la lista del servidor.

Las escrituras exigen el mismo Origin que el resto de la API (CSRF). Solo se aceptan endpoints de los
servicios push de los navegadores (policy.endpoint_permitido).
"""

import logging

import asyncpg
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from app.api.routes import Db, User
from app.db import push
from app.notifications import policy
from app.notifications.dispatcher import Despachador, NotifierNoDisponible
from app.security.auth import AuthService

router = APIRouter(prefix="/api/notificaciones")
logger = logging.getLogger(__name__)


class Claves(BaseModel):
    model_config = ConfigDict(extra="forbid")
    p256dh: str = Field(min_length=1, max_length=policy.MAX_CLAVE, pattern=r"^[A-Za-z0-9_\-=]+$")
    auth: str = Field(min_length=1, max_length=policy.MAX_CLAVE, pattern=r"^[A-Za-z0-9_\-=]+$")


class SuscripcionIn(BaseModel):
    model_config = ConfigDict(extra="ignore")  # el navegador manda también expirationTime
    endpoint: str = Field(min_length=1, max_length=policy.MAX_ENDPOINT)
    keys: Claves


class BajaIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    endpoint: str = Field(min_length=1, max_length=policy.MAX_ENDPOINT)


def _despachador(request: Request) -> Despachador:
    despachador = getattr(request.app.state, "notificaciones", None)
    if despachador is None:
        raise HTTPException(status_code=503, detail="Notificaciones no disponibles")
    return despachador


def _mismo_origen(request: Request) -> None:
    auth: AuthService = request.app.state.auth
    if request.headers.get("origin") != auth.settings.public_origin:
        raise HTTPException(status_code=403, detail="Origen inválido")


def _aplica(user: User) -> None:
    if not policy.POLITICA.get(user.role):
        raise HTTPException(status_code=403, detail="Tu perfil no recibe notificaciones en el navegador")


@router.get("")
async def estado(request: Request, user: User, db: Db) -> dict[str, object]:
    severidades = sorted(policy.POLITICA.get(user.role, frozenset()))
    if not severidades:
        return {"aplica": False, "severidades": []}
    try:
        clave = await _despachador(request).clave_publica()
    except NotifierNoDisponible:
        return {"aplica": True, "disponible": False, "severidades": severidades}
    suscritos = len(await push.de_usuario(db, user.subject))
    respuesta: dict[str, object] = {"aplica": True, "disponible": True, "clave_publica": clave,
                                    "severidades": severidades, "navegadores": suscritos}
    if user.role == "tecnico":  # solo el técnico administra (y prueba) el correo de alertas
        respuesta["correo"] = await _despachador(request).correo_disponible()
    return respuesta


@router.post("/suscripcion", status_code=204)
async def suscribir(request: Request, body: SuscripcionIn, user: User, db: Db) -> None:
    _mismo_origen(request)
    _aplica(user)
    if not policy.endpoint_permitido(body.endpoint):
        raise HTTPException(status_code=422, detail="Servicio de notificaciones no reconocido")
    try:
        await push.guardar(db, push.Suscripcion(user.subject, user.role, body.endpoint,
                                                body.keys.p256dh, body.keys.auth))
    except push.LimiteSuscripciones as exc:
        raise HTTPException(
            status_code=409, detail="Demasiados navegadores suscritos en esta cuenta",
        ) from exc
    except (OSError, asyncpg.PostgresError) as exc:
        logger.error("No se pudo guardar la suscripción push (%s)", type(exc).__name__)
        raise HTTPException(status_code=503, detail="No se pudo guardar la suscripción") from exc


@router.delete("/suscripcion", status_code=204)
async def desuscribir(request: Request, body: BajaIn, user: User, db: Db) -> None:
    _mismo_origen(request)
    await push.borrar(db, user.subject, body.endpoint)


@router.post("/prueba")
async def prueba(request: Request, user: User) -> dict[str, int]:
    _mismo_origen(request)
    _aplica(user)
    try:
        enviadas = await _despachador(request).probar(user.subject)
    except NotifierNoDisponible as exc:
        raise HTTPException(status_code=503, detail="Notificaciones no disponibles") from exc
    return {"enviadas": enviadas}


@router.post("/correo-prueba")
async def correo_prueba(request: Request, user: User) -> dict[str, int]:
    _mismo_origen(request)
    if user.role != "tecnico":
        raise HTTPException(status_code=403, detail="Solo para técnicos")
    try:
        enviados = await _despachador(request).correo_prueba()
    except NotifierNoDisponible as exc:
        raise HTTPException(status_code=503, detail="El correo de alertas no está configurado") from exc
    if not enviados:
        raise HTTPException(status_code=502, detail="El servidor de correo rechazó el envío")
    return {"enviados": enviados}
