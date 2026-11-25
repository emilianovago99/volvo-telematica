"""Suscripción del navegador a notificaciones push (docs/notificaciones.md).

  GET    /api/notificaciones           → si aplican al rol, clave pública VAPID y si este usuario ya tiene
                                         navegadores suscritos.
  POST   /api/notificaciones/suscripcion → alta del navegador actual (PushSubscription.toJSON()).
  DELETE /api/notificaciones/suscripcion → baja del navegador actual.
  POST   /api/notificaciones/prueba    → notificación de prueba a los navegadores propios.
  POST   /api/notificaciones/correo-prueba → (técnico) correo de prueba a la lista del servidor.
  GET    /api/notificaciones/resumen?tipo=diario|confiabilidad[&empresa=<id>] → vista previa del reporte por
                                         correo (asunto, texto, HTML y CSV adjuntos). Diario: responsable (su
                                         empresa) o técnico; confiabilidad (diario de ingeniería): técnico.
  POST   /api/notificaciones/resumen   → envía ese reporte ahora a sus destinatarios configurados.

Las escrituras exigen el mismo Origin que el resto de la API (CSRF). Solo se aceptan endpoints de los
servicios push de los navegadores (policy.endpoint_permitido).
"""

import logging
from typing import Literal

import asyncpg
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from app.api.routes import Db, User
from app.db import push
from app.notifications import policy, reportes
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
    if not policy.aplica(user.role):
        raise HTTPException(status_code=403, detail="Tu perfil no recibe notificaciones en el navegador")


@router.get("")
async def estado(request: Request, user: User, db: Db) -> dict[str, object]:
    recibe = policy.DESCRIPCION.get(user.role, [])
    if not policy.aplica(user.role):
        return {"aplica": False, "recibe": []}
    # Reportes por correo que este rol puede ver o enviar (vista previa siempre; envío si hay correo).
    resumenes = ["diario", "confiabilidad"] if user.role == "tecnico" else ["diario"]
    correo = await _despachador(request).correo_disponible()
    try:
        clave = await _despachador(request).clave_publica()
    except NotifierNoDisponible:
        return {"aplica": True, "disponible": False, "recibe": recibe, "resumenes": resumenes,
                "correo": correo}
    suscritos = len(await push.de_usuario(db, user.subject))
    return {"aplica": True, "disponible": True, "clave_publica": clave, "recibe": recibe,
            "navegadores": suscritos, "resumenes": resumenes, "correo": correo,
            # Solo el técnico prueba el correo general de alertas.
            "correo_prueba": user.role == "tecnico" and correo}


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


# ------------------------------------------------------------------ reportes por correo

async def _reporte(request: Request, user: User, db: Db, tipo: str, empresa: str | None):
    """Arma el reporte que corresponde al usuario y devuelve (reporte, destinatarios)."""
    auth: AuthService = request.app.state.auth
    despachador = _despachador(request)
    s = auth.settings
    if db is None:
        raise HTTPException(status_code=503, detail="Base de datos no disponible")
    if tipo == "confiabilidad":
        if user.role != "tecnico":
            raise HTTPException(status_code=403, detail="El reporte de confiabilidad es para técnicos")
        return await reportes.reporte_tecnico(db, auth, s.public_origin, s.zona_horaria), s.correos_tecnicos
    if user.role not in ("tecnico", "responsable"):
        raise HTTPException(status_code=403, detail="Tu perfil no recibe reportes")
    visibles = [e for e in auth.assignments.scope(user.subject, user.role) if e.buses]
    if empresa:
        e = next((x for x in visibles if x.id == empresa), None)
    else:
        e = visibles[0] if visibles else None
    if e is None:
        raise HTTPException(status_code=404, detail="Empresa no encontrada")
    r = await reportes.resumen_diario(db, e, s.public_origin, s.zona_horaria, despachador.contacto_posventa)
    return r, despachador.correos_empresa.get(e.id, [])  # solo la lista de la empresa (ver correos_de)


@router.get("/resumen")
async def ver_resumen(
    request: Request,
    user: User,
    db: Db,
    tipo: Literal["diario", "confiabilidad"] = "diario",
    empresa: str | None = None,
) -> dict[str, object]:
    try:
        r, para = await _reporte(request, user, db, tipo, empresa)
    except (OSError, asyncpg.PostgresError) as exc:
        logger.error("No se pudo generar el reporte (%s)", type(exc).__name__)
        raise HTTPException(status_code=503, detail="No se pudo generar el reporte") from exc
    return {**r.a_dict(), "destinatarios": len(para)}


class ResumenIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tipo: Literal["diario", "confiabilidad"] = "diario"
    empresa: str | None = Field(default=None, max_length=64)


@router.post("/resumen")
async def enviar_resumen(request: Request, body: ResumenIn, user: User, db: Db) -> dict[str, int]:
    _mismo_origen(request)
    try:
        r, para = await _reporte(request, user, db, body.tipo, body.empresa)
    except (OSError, asyncpg.PostgresError) as exc:
        logger.error("No se pudo generar el reporte (%s)", type(exc).__name__)
        raise HTTPException(status_code=503, detail="No se pudo generar el reporte") from exc
    if not para:
        raise HTTPException(status_code=503, detail="No hay destinatarios de correo configurados")
    try:
        ok = await _despachador(request).enviar_correo(r.a_dict(), para, lanzar=True)
    except NotifierNoDisponible as exc:
        raise HTTPException(status_code=503, detail="El correo no está configurado en el servidor") from exc
    if not ok:
        raise HTTPException(status_code=502, detail="El servidor de correo rechazó el envío")
    return {"enviados": len(para)}
