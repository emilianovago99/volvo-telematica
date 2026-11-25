"""Endpoints REST (prefijo /api, enrutado por nginx).

Todas las consultas (salvo /health) requieren sesión y se limitan a las unidades que el usuario puede ver,
con el mismo alcance que /ws/live. Una unidad fuera de alcance responde 404 (no se revela si existe).
"""

import logging
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal

import asyncpg
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from app import ingenieria
from app import vida_util as vu
from app.contracts import (
    AsignacionCambio,
    EmpresaPerfil,
    EmpresaPerfilCambio,
    EstiloCrear,
    EstiloEditar,
    EstilosCambiaron,
    LiveEnvelope,
)
from app.db import audit, repository
from app.db.pool import Database
from app.security import permisos
from app.security.auth import AuthService, Principal

router = APIRouter(prefix="/api")
logger = logging.getLogger(__name__)

MAX_RANGO = timedelta(hours=24)


@router.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


def principal(request: Request, response: Response) -> Principal:
    auth: AuthService = request.app.state.auth
    session = auth.session(request.cookies.get("volvo_session"))
    if not session:
        raise HTTPException(status_code=401, detail="Sesión requerida")
    response.headers["Cache-Control"] = "no-store"
    return session.principal


def database(request: Request) -> Database:
    db = getattr(request.app.state, "db", None)
    if db is None:
        raise HTTPException(status_code=503, detail="Base de datos no disponible")
    return db


User = Annotated[Principal, Depends(principal)]
Db = Annotated[Database, Depends(database)]


@router.get("/buses")
async def buses(user: User, db: Db) -> list[dict]:
    """Unidades visibles con su modelo y última recepción. Las asignadas que aún no están en la BD
    aparecen con modelo null (el dashboard usa su modelo por defecto)."""
    rows = {r["bus_id"]: r for r in await repository.list_buses(db, user.buses)}
    sin_registro = {"modelo": None, "activo": True, "ultima": None}
    return [rows.get(b, {"bus_id": b, **sin_registro}) for b in sorted(user.buses)]


@router.get("/buses/{bus_id}/telemetry")
async def telemetry(
    bus_id: str,
    user: User,
    db: Db,
    desde: datetime | None = None,
    hasta: datetime | None = None,
    limite: Annotated[int, Query(ge=1, le=2000)] = 500,
) -> list[dict]:
    if bus_id not in user.buses:
        raise HTTPException(status_code=404, detail="Unidad no encontrada")
    hasta = _aware(hasta) or datetime.now(UTC)
    desde = _aware(desde) or hasta - timedelta(minutes=30)
    if desde > hasta or hasta - desde > MAX_RANGO:
        raise HTTPException(status_code=422, detail="Rango inválido (máximo 24 h)")
    return await repository.telemetry_history(db, bus_id, desde, hasta, limite)


# Intervalo de agregación según el periodo: ~100-300 puntos por gráfica.
BUCKETS = {1: 60, 6: 300, 24: 900, 72: 1800, 168: 3600}


@router.get("/buses/{bus_id}/resumen")
async def resumen(
    bus_id: str,
    user: User,
    db: Db,
    horas: Annotated[int, Query()] = 24,
) -> dict:
    """Histórico agregado (para gráficas de 1 h a 7 días y para la cobertura de datos)."""
    if bus_id not in user.buses:
        raise HTTPException(status_code=404, detail="Unidad no encontrada")
    if not (permisos.WIDGETS_RESUMEN & (await permisos.efectivos(db, user)).widgets):
        raise HTTPException(status_code=403, detail="Sin permiso para ver el histórico")
    if horas not in BUCKETS:
        raise HTTPException(status_code=422, detail=f"horas debe ser uno de {sorted(BUCKETS)}")
    hasta = datetime.now(UTC)
    desde = hasta - timedelta(hours=horas)
    bucket_s = BUCKETS[horas]
    puntos = await repository.telemetry_summary(db, bus_id, desde, hasta, bucket_s)
    return {"desde": desde, "hasta": hasta, "bucket_s": bucket_s, "puntos": puntos}


@router.get("/alerts")
async def alerts(
    user: User,
    db: Db,
    bus_id: str | None = None,
    horas: Annotated[int, Query(ge=1, le=168)] = 24,
    limite: Annotated[int, Query(ge=1, le=1000)] = 200,
) -> list[dict]:
    if bus_id is not None and bus_id not in user.buses:
        raise HTTPException(status_code=404, detail="Unidad no encontrada")
    scope = [bus_id] if bus_id else sorted(user.buses)
    return await repository.recent_alerts(db, scope, datetime.now(UTC) - timedelta(hours=horas), limite)


@router.get("/security-events")
async def security_events(
    user: User,
    db: Db,
    horas: Annotated[int, Query(ge=1, le=168)] = 24,
    limite: Annotated[int, Query(ge=1, le=500)] = 100,
) -> dict:
    """Bitácora de ciberseguridad. Solo técnicos: los eventos contienen datos controlados por atacantes."""
    if user.role != "tecnico":
        raise HTTPException(status_code=403, detail="Solo para técnicos")
    desde = datetime.now(UTC) - timedelta(hours=horas)
    return {
        **await repository.security_stats(db, desde),
        "eventos": await repository.recent_security_events(db, desde, limite),
    }


@router.get("/auditoria")
async def auditoria(
    user: User,
    db: Db,
    desde: datetime | None = None,
    hasta: datetime | None = None,
    usuario: Annotated[str | None, Query(max_length=128)] = None,
    accion: Annotated[str | None, Query(max_length=16)] = None,
    recurso: Annotated[str | None, Query(max_length=128)] = None,
    resultado: Literal["exito", "fallo"] | None = None,
    antes_id: Annotated[int | None, Query(ge=1)] = None,
    limite: Annotated[int, Query(ge=1, le=100)] = 50,
) -> dict:
    if user.role != "tecnico":
        raise HTTPException(status_code=403, detail="Solo para técnicos")
    desde, hasta = _aware(desde), _aware(hasta)
    if desde and hasta and desde > hasta:
        raise HTTPException(status_code=422, detail="Rango inválido")
    rows = await audit.list_audit(db, desde, hasta, usuario, accion, recurso, resultado, antes_id, limite + 1)
    hay_mas = len(rows) > limite
    rows = rows[:limite]
    return {"eventos": rows, "siguiente": rows[-1]["id"] if hay_mas else None}


def _aware(dt: datetime | None) -> datetime | None:
    return dt.replace(tzinfo=UTC) if dt is not None and dt.tzinfo is None else dt


# ---------------------------------------------------------------- Empresas (presentación compartida)


@router.get("/empresas")
async def empresas(user: User, db: Db) -> list[dict]:
    """Empresas visibles con su nombre oficial y su presentación (nombre visible, abreviatura, color)."""
    perfiles = {p["id"]: p for p in await repository.empresas_perfil(db, [e.id for e in user.empresas])}
    vacio = {"nombre": None, "abrev": None, "color": None, "actualizado_en": None, "actualizado_por": None}
    return [
        {**vacio, **perfiles.get(e.id, {}), "id": e.id, "nombre_oficial": e.nombre, "buses": list(e.buses)}
        for e in user.empresas
    ]


@router.patch("/empresas/{empresa_id}")
async def editar_empresa(
    empresa_id: str, cambio: EmpresaPerfilCambio, request: Request, user: User, db: Db
) -> dict:
    """Cambia la presentación de una empresa PARA TODOS los usuarios. Solo técnicos.

    Un campo en null vuelve a su valor por defecto; los campos omitidos no cambian. Cada cambio queda en
    telematica.empresas_perfil_historial y se difunde por /ws/live a quienes ven la empresa.
    """
    auth = request.app.state.auth
    if request.headers.get("origin") != auth.settings.public_origin:
        raise HTTPException(status_code=403, detail="Origen inválido")
    if user.role != "tecnico":
        raise HTTPException(status_code=403, detail="Solo los técnicos pueden editar empresas")
    if empresa_id not in auth.assignments.empresas:
        raise HTTPException(status_code=404, detail="Empresa no encontrada")
    cambios = cambio.model_dump(include=cambio.model_fields_set)
    if not cambios:
        raise HTTPException(status_code=422, detail="Sin cambios")

    perfil = await repository.actualizar_empresa_perfil(
        db, empresa_id, cambios, user.username, user.subject, request.state.audit_event,
    )
    request.state.audit_saved = True
    logger.info("Empresa %s editada por %s: %s", empresa_id, user.username, sorted(cambios))
    await request.app.state.ws.broadcast(LiveEnvelope(type="empresa", data=EmpresaPerfil(**perfil)))
    return perfil


# ---------------------------------------------------------------- Permisos de vista


class PermisosCambio(BaseModel):
    model_config = ConfigDict(extra="forbid")

    widgets: Annotated[list[Annotated[str, Field(max_length=32)]], Field(max_length=32)]
    exportar: bool


@router.get("/permisos")
async def listar_permisos(request: Request, user: User, db: Db) -> list[dict]:
    """Permisos que el usuario puede otorgar: técnico → responsable y chofer de cada empresa;
    responsable → chofer de su empresa. Incluye el catálogo otorgable y si son los por defecto."""
    roles = permisos.roles_otorgables(user)
    if not roles:
        raise HTTPException(status_code=403, detail="Sin permiso para otorgar permisos")
    auth: AuthService = request.app.state.auth
    empresas = (
        list(auth.assignments.empresas.values()) if user.role == "tecnico"
        else [e for e in user.empresas if e.id == permisos.empresa_del_usuario(user)]
    )
    filas = await repository.permisos_vista(db, [e.id for e in empresas])
    guardados = {(r["empresa_id"], r["rol"]): r for r in filas}
    out = []
    for e in empresas:
        for rol in roles:
            r = guardados.get((e.id, rol))
            base = permisos.por_defecto(rol)
            otorgables = permisos.OTORGABLES[rol]
            out.append({
                "empresa_id": e.id,
                "empresa_nombre": e.nombre,
                "rol": rol,
                "otorgables": list(permisos.OTORGABLES[rol]),
                "por_defecto": base.a_dict(),
                "widgets": sorted(w for w in r["widgets"] if w in otorgables) if r else sorted(base.widgets),
                "exportar": r["exportar"] if r else base.exportar,
                "personalizado": r is not None,
                "actualizado_en": r["actualizado_en"] if r else None,
                "actualizado_por": r["actualizado_por"] if r else None,
            })
    return out


@router.get("/permisos/cuentas")
async def listar_permisos_cuentas(request: Request, user: User, db: Db) -> list[dict]:
    """Cuentas asignadas que el usuario puede administrar, con sus permisos heredados o particulares."""
    roles = permisos.roles_otorgables(user)
    if not roles:
        raise HTTPException(status_code=403, detail="Sin permiso para otorgar permisos")
    auth: AuthService = request.app.state.auth
    perfiles = {e.id: e for e in auth.assignments.empresas.values()}
    bases = {
        (f["empresa_id"], f["rol"]): f
        for f in await repository.permisos_vista(db, perfiles)
    }
    sesiones = {
        s.principal.subject: s.principal.username for s in auth.sessions.values()
    }
    cuentas = []
    for sujeto, asignacion in auth.assignments.usuarios.items():
        empresa_id = asignacion.get("empresa")
        empresa = perfiles.get(empresa_id or "")
        if empresa is None:
            continue
        rol = "chofer" if "bus" in asignacion else "responsable"
        if rol not in roles or not permisos.puede_otorgar(user, empresa_id, rol):
            continue
        base = permisos.por_defecto(rol)
        configuracion = bases.get((empresa_id, rol))
        if configuracion:
            base = permisos.Permisos(
                frozenset(w for w in configuracion["widgets"] if w in permisos.OTORGABLES[rol]),
                bool(configuracion["exportar"]),
            )
        individual = await repository.permisos_cuenta(db, sujeto)
        tiene_excepcion = bool(
            individual and individual["empresa_id"] == empresa_id and individual["rol"] == rol
            and individual["widgets"] is not None
        )
        vigente = (
            permisos.Permisos(
                frozenset(w for w in individual["widgets"] if w in base.widgets),
                bool(individual["exportar"]) and base.exportar,
            )
            if tiene_excepcion else base
        )
        cuentas.append({
            "cuenta_id": sujeto,
            "nombre": asignacion.get("nombre") or sesiones.get(sujeto, sujeto),
            "empresa_id": empresa_id,
            "empresa_nombre": empresa.nombre,
            "rol": rol,
            "otorgables": list(permisos.OTORGABLES[rol]),
            "heredados": base.a_dict(),
            "widgets": sorted(vigente.widgets),
            "exportar": vigente.exportar,
            "personalizado": tiene_excepcion,
            "actualizado_en": individual["actualizado_en"] if tiene_excepcion else None,
            "actualizado_por": individual["actualizado_por"] if tiene_excepcion else None,
        })
    return cuentas


@router.put("/permisos/{empresa_id}/{rol}")
async def guardar_permisos(
    empresa_id: str, rol: str, cambio: PermisosCambio, request: Request, user: User, db: Db
) -> dict:
    auth: AuthService = request.app.state.auth
    if request.headers.get("origin") != auth.settings.public_origin:
        raise HTTPException(status_code=403, detail="Origen inválido")
    if empresa_id not in auth.assignments.empresas:
        raise HTTPException(status_code=404, detail="Empresa no encontrada")
    if not permisos.puede_otorgar(user, empresa_id, rol):
        raise HTTPException(status_code=403, detail="No puedes otorgar permisos a ese rol en esa empresa")
    no_validos = sorted(set(cambio.widgets) - set(permisos.OTORGABLES[rol]))
    if no_validos:
        raise HTTPException(status_code=422, detail=f"Paneles no otorgables a {rol}: {', '.join(no_validos)}")
    pedidos = set(cambio.widgets)
    widgets = [w for w in permisos.OTORGABLES[rol] if w in pedidos]  # orden del catálogo, sin duplicados
    r = await repository.guardar_permisos_vista(
        db, empresa_id, rol, widgets, cambio.exportar, user.username, user.subject, request.state.audit_event,
    )
    request.state.audit_saved = True
    logger.info(
        "Permisos de %s en %s cambiados por %s: %s exportar=%s",
        rol, empresa_id, user.username, widgets, cambio.exportar,
    )
    return r


@router.put("/permisos/cuentas/{sujeto}/paneles")
async def guardar_permisos_cuenta(
    sujeto: str, cambio: PermisosCambio, request: Request, user: User, db: Db
) -> dict:
    auth: AuthService = request.app.state.auth
    if request.headers.get("origin") != auth.settings.public_origin:
        raise HTTPException(status_code=403, detail="Origen inválido")
    asignacion = auth.assignments.usuarios.get(sujeto)
    if asignacion is None or "empresa" not in asignacion:
        raise HTTPException(status_code=404, detail="Cuenta no encontrada")
    empresa_id = asignacion["empresa"]
    rol = "chofer" if "bus" in asignacion else "responsable"
    if not permisos.puede_otorgar(user, empresa_id, rol):
        raise HTTPException(status_code=403, detail="No puedes otorgar permisos a esa cuenta")
    no_validos = sorted(set(cambio.widgets) - set(permisos.OTORGABLES[rol]))
    if no_validos:
        raise HTTPException(status_code=422, detail=f"Paneles no otorgables a {rol}: {', '.join(no_validos)}")
    pedidos = set(cambio.widgets)
    base = await permisos.por_empresa(db, empresa_id, rol)
    if pedidos - base.widgets or (cambio.exportar and not base.exportar):
        raise HTTPException(status_code=422, detail="Los permisos de la cuenta no pueden exceder los del rol")
    widgets = [w for w in permisos.OTORGABLES[rol] if w in pedidos]
    guardados = await repository.guardar_permisos_cuenta(
        db, sujeto, empresa_id, rol, widgets, cambio.exportar, user.username, user.subject,
        request.state.audit_event,
    )
    request.state.audit_saved = True
    logger.info("Permisos de la cuenta %s cambiados por %s", sujeto, user.username)
    return {
        "cuenta_id": sujeto, "widgets": guardados["widgets"], "exportar": guardados["exportar"],
        "personalizado": True, "actualizado_en": guardados["actualizado_en"],
        "actualizado_por": guardados["actualizado_por"],
    }


@router.post("/permisos/cuentas/{sujeto}/restablecer")
async def restablecer_permisos_cuenta(
    sujeto: str, request: Request, user: User, db: Db
) -> dict:
    auth: AuthService = request.app.state.auth
    if request.headers.get("origin") != auth.settings.public_origin:
        raise HTTPException(status_code=403, detail="Origen inválido")
    asignacion = auth.assignments.usuarios.get(sujeto)
    if asignacion is None or "empresa" not in asignacion:
        raise HTTPException(status_code=404, detail="Cuenta no encontrada")
    empresa_id = asignacion["empresa"]
    rol = "chofer" if "bus" in asignacion else "responsable"
    if not permisos.puede_otorgar(user, empresa_id, rol):
        raise HTTPException(status_code=403, detail="No puedes otorgar permisos a esa cuenta")
    guardados = await repository.guardar_permisos_cuenta(
        db, sujeto, empresa_id, rol, None, None, user.username, user.subject, request.state.audit_event,
    )
    request.state.audit_saved = True
    base = await permisos.por_empresa(db, empresa_id, rol)
    logger.info("Permisos de la cuenta %s restablecidos por %s", sujeto, user.username)
    return {
        "cuenta_id": sujeto, **base.a_dict(), "personalizado": False,
        "actualizado_en": guardados["actualizado_en"], "actualizado_por": guardados["actualizado_por"],
    }


# ---------------------------------------------------------------- Biblioteca de estilos (gemelo 3D)
# Técnico: crea estilos para todas las empresas (o para una), edita cualquiera y asigna en cualquier empresa.
# Responsable: crea, edita y asigna estilos de SU empresa; usa los de todas las empresas sin editarlos.
# Chofer: solo ve.

SIN_MIGRAR = "La base de datos no tiene la biblioteca de estilos: aplica las migraciones (make migrar)."


def _repetido(nombre: str | None) -> str:
    return f"Ya existe un estilo llamado «{nombre}»"


def _empresa_de_bus(auth: AuthService, bus_id: str) -> str | None:
    return next((e.id for e in auth.assignments.empresas.values() if bus_id in e.buses), None)


def _empresas_visibles(user: Principal, auth: AuthService) -> list[str]:
    return list(auth.assignments.empresas) if user.role == "tecnico" else [e.id for e in user.empresas]


def _puede_asignar(user: Principal, empresa_id: str) -> bool:
    if user.role == "tecnico":
        return True
    return user.role == "responsable" and any(e.id == empresa_id for e in user.empresas)


def _puede_gestionar(user: Principal, estilo: dict) -> bool:
    """Editar, renombrar o eliminar: técnico cualquiera; responsable solo los de su empresa."""
    if user.role == "tecnico":
        return True
    return user.role == "responsable" and estilo["empresa_id"] is not None and any(
        e.id == estilo["empresa_id"] for e in user.empresas
    )


def _origen_valido(request: Request) -> AuthService:
    auth: AuthService = request.app.state.auth
    if request.headers.get("origin") != auth.settings.public_origin:
        raise HTTPException(status_code=403, detail="Origen inválido")
    return auth


async def _avisar(request: Request, empresa_id: str | None) -> None:
    """Pide a los navegadores afectados que vuelvan a cargar los estilos."""
    evento = EstilosCambiaron(empresas=None if empresa_id is None else [empresa_id])
    await request.app.state.ws.broadcast(LiveEnvelope(type="estilos", data=evento))


async def _estilo_gestionable(db: Database, user: Principal, estilo_id: int) -> dict:
    estilo = await repository.estilo_por_id(db, estilo_id)
    if estilo is None:
        raise HTTPException(status_code=404, detail="Estilo no encontrado")
    if not _puede_gestionar(user, estilo):
        raise HTTPException(status_code=403, detail="No puedes modificar este estilo")
    return estilo


@router.get("/estilos")
async def listar_estilos(request: Request, user: User, db: Db) -> dict:
    """Biblioteca visible (con dónde se usa cada estilo y si el usuario puede gestionarlo) y asignaciones de
    sus empresas y unidades. Lo no asignado hereda: unidad → empresa → estilo predeterminado del dashboard."""
    auth: AuthService = request.app.state.auth
    empresas = _empresas_visibles(user, auth)
    try:
        lib = await repository.biblioteca(db, empresas)
        asig = await repository.asignaciones(db, [e.id for e in user.empresas], sorted(user.buses))
    except asyncpg.UndefinedTableError:
        logger.error("Falta la biblioteca de estilos: ejecutar database/init/07_biblioteca_estilos.sql")
        raise HTTPException(status_code=503, detail=SIN_MIGRAR) from None
    salida: dict = {"biblioteca": [], "asignaciones": {"empresas": {}, "buses": {}}}
    for e in lib:
        salida["biblioteca"].append({**e, "gestionable": _puede_gestionar(user, e)})
    for a in asig:
        salida["asignaciones"]["empresas" if a["ambito"] == "empresa" else "buses"][a["ref"]] = a["estilo_id"]
    return salida


@router.post("/estilos/biblioteca", status_code=201)
async def crear_estilo(cuerpo: EstiloCrear, request: Request, user: User, db: Db) -> dict:
    auth = _origen_valido(request)
    if user.role == "tecnico":
        empresa_id = cuerpo.empresa_id
        if empresa_id is not None and empresa_id not in auth.assignments.empresas:
            raise HTTPException(status_code=404, detail="Empresa no encontrada")
    elif user.role == "responsable" and user.empresas:
        empresa_id = user.empresas[0].id  # siempre de su empresa
    else:
        raise HTTPException(status_code=403, detail="No puedes crear estilos")
    try:
        r = await repository.crear_estilo(
            db, cuerpo.nombre, empresa_id, cuerpo.estilo.model_dump(), user.username, user.subject,
            request.state.audit_event,
        )
    except asyncpg.UniqueViolationError:
        raise HTTPException(status_code=409, detail=_repetido(cuerpo.nombre)) from None
    request.state.audit_saved = True
    logger.info("Estilo %s «%s» creado por %s", r["id"], r["nombre"], user.username)
    await _avisar(request, empresa_id)
    return r


@router.put("/estilos/biblioteca/{estilo_id}")
async def editar_estilo(estilo_id: int, cambio: EstiloEditar, request: Request, user: User, db: Db) -> dict:
    """Renombra y/o cambia el estilo: se aplica a TODAS las unidades y empresas que lo usan."""
    _origen_valido(request)
    if cambio.nombre is None and cambio.estilo is None:
        raise HTTPException(status_code=422, detail="Sin cambios")
    actual = await _estilo_gestionable(db, user, estilo_id)
    accion = "renombrar" if cambio.estilo is None else "editar"
    try:
        r = await repository.editar_estilo(
            db, estilo_id, cambio.nombre, cambio.estilo.model_dump() if cambio.estilo else None, accion,
            user.username, user.subject, request.state.audit_event,
        )
    except asyncpg.UniqueViolationError:
        raise HTTPException(status_code=409, detail=_repetido(cambio.nombre)) from None
    if r is None:
        raise HTTPException(status_code=404, detail="Estilo no encontrado")
    request.state.audit_saved = True
    await _avisar(request, actual["empresa_id"])
    return r


@router.delete("/estilos/biblioteca/{estilo_id}")
async def eliminar_estilo(estilo_id: int, request: Request, user: User, db: Db) -> dict:
    """Eliminación lógica: quienes lo usaban vuelven a heredar. El historial se conserva."""
    _origen_valido(request)
    actual = await _estilo_gestionable(db, user, estilo_id)
    quitados = await repository.eliminar_estilo(
        db, estilo_id, user.username, user.subject, request.state.audit_event,
    )
    if quitados is None:
        raise HTTPException(status_code=404, detail="Estilo no encontrado")
    request.state.audit_saved = True
    logger.info("Estilo %s eliminado por %s (lo usaban: %s)", estilo_id, user.username, quitados)
    await _avisar(request, actual["empresa_id"])
    return {"eliminado": estilo_id, "quitado_de": quitados}


@router.get("/estilos/biblioteca/{estilo_id}/versiones")
async def versiones_estilo(estilo_id: int, user: User, db: Db) -> list[dict]:
    await _estilo_gestionable(db, user, estilo_id)
    return await repository.versiones_estilo(db, estilo_id)


@router.post("/estilos/biblioteca/{estilo_id}/versiones/{version_id}/restaurar")
async def restaurar_version(estilo_id: int, version_id: int, request: Request, user: User, db: Db) -> dict:
    """Vuelve a una versión anterior (nombre y estilo); queda como una versión nueva en el historial."""
    _origen_valido(request)
    actual = await _estilo_gestionable(db, user, estilo_id)
    version = await repository.version_estilo(db, estilo_id, version_id)
    if version is None:
        raise HTTPException(status_code=404, detail="Versión no encontrada")
    try:
        r = await repository.editar_estilo(
            db, estilo_id, version["nombre"], version["estilo"], "restaurar", user.username, user.subject,
            request.state.audit_event,
        )
    except asyncpg.UniqueViolationError:
        raise HTTPException(status_code=409, detail="Otro estilo ya usa el nombre de esa versión") from None
    if r is None:
        raise HTTPException(status_code=404, detail="Estilo no encontrado")
    request.state.audit_saved = True
    await _avisar(request, actual["empresa_id"])
    return r


@router.put("/estilos/{ambito}/{ref}")
async def asignar_estilo(
    ambito: Literal["empresa", "bus"], ref: str, cambio: AsignacionCambio,
    request: Request, user: User, db: Db,
) -> dict:
    """Qué estilo de la biblioteca usa una empresa o una unidad (null = heredar)."""
    auth = _origen_valido(request)
    if ambito == "empresa":
        empresa_id = ref if ref in auth.assignments.empresas else None
    else:
        empresa_id = _empresa_de_bus(auth, ref)
    if empresa_id is None:
        raise HTTPException(status_code=404, detail="Empresa o unidad no encontrada")
    if not _puede_asignar(user, empresa_id):
        raise HTTPException(status_code=403, detail="No puedes cambiar el estilo de esa empresa")
    if cambio.estilo_id is not None:
        estilo = await repository.estilo_por_id(db, cambio.estilo_id)
        # Solo estilos vigentes y disponibles para esa empresa (de todas las empresas o de ella misma).
        if estilo is None or estilo["empresa_id"] not in (None, empresa_id):
            raise HTTPException(status_code=422, detail="Ese estilo no está disponible para esta empresa")
    r = await repository.asignar_estilo(
        db, ambito, ref, cambio.estilo_id, user.username, user.subject, request.state.audit_event,
    )
    request.state.audit_saved = True
    await _avisar(request, empresa_id)
    return r


# ---------------------------------------------------------------- Vida útil de sensores (Posventa)

SIN_MIGRAR_VIDA = "La base de datos no tiene la tabla de componentes: aplica las migraciones (make migrar)."


@router.get("/vida-util")
async def vida_util(user: User, db: Db, bus_id: str | None = None) -> list[dict]:
    """Vida útil de cada sensor instalado en las unidades visibles, con su semáforo y fecha estimada."""
    if bus_id is not None and bus_id not in user.buses:
        raise HTTPException(status_code=404, detail="Unidad no encontrada")
    if not (permisos.WIDGETS_VIDA_UTIL & (await permisos.efectivos(db, user)).widgets):
        raise HTTPException(status_code=403, detail="Sin permiso para ver la vida útil")
    try:
        filas = await repository.vida_util(db, [bus_id] if bus_id else sorted(user.buses))
    except asyncpg.UndefinedTableError:
        logger.error("Falta la tabla de componentes: ejecutar database/init/09_vida_util.sql")
        raise HTTPException(status_code=503, detail=SIN_MIGRAR_VIDA) from None
    ahora = datetime.now(UTC)
    return [vu.calcular(f, ahora) for f in filas]


@router.post("/vida-util/{bus_id}/{sensor}/reemplazo", status_code=201)
async def registrar_reemplazo(bus_id: str, sensor: str, request: Request, user: User, db: Db) -> dict:
    """Registra que se cambió el sensor en el servicio: el contador vuelve a 0 y se guarda el historial."""
    _origen_valido(request)
    if user.role not in ("tecnico", "responsable"):
        raise HTTPException(status_code=403, detail="Solo técnicos y responsables registran cambios")
    if bus_id not in user.buses:
        raise HTTPException(status_code=404, detail="Unidad no encontrada")
    cat = vu.CATALOGO.get(sensor)
    if cat is None:
        raise HTTPException(status_code=404, detail="Sensor sin vida útil registrada")
    try:
        nuevo = await repository.reemplazar_componente(
            db, bus_id, sensor, cat.modelo, cat.unidad, cat.vida_nominal, user.username,
            request.state.audit_event,
        )
    except asyncpg.UndefinedTableError:
        raise HTTPException(status_code=503, detail=SIN_MIGRAR_VIDA) from None
    if nuevo is None:
        raise HTTPException(status_code=404, detail="La unidad no tiene ese sensor registrado")
    request.state.audit_saved = True
    logger.info("Reemplazo de %s en %s registrado por %s", sensor, bus_id, user.username)
    return {"id": nuevo, "bus_id": bus_id, "sensor": sensor}


# ---------------------------------------------------------------- Ingeniería (técnico)

ING_HORAS = {24: 3600, 168: 86400}  # periodo -> tamaño de la cubeta de la serie


@router.get("/ingenieria")
async def vista_ingenieria(
    request: Request, user: User, db: Db, horas: Annotated[int, Query()] = 24, bus_id: str | None = None,
) -> dict:
    """Qué falló, cómo, cada cuánto y por qué, y el uso de cada componente (solo técnicos)."""
    if user.role != "tecnico":
        raise HTTPException(status_code=403, detail="Solo el equipo de Ingeniería (técnico)")
    if horas not in ING_HORAS:
        raise HTTPException(status_code=422, detail=f"horas debe ser uno de {sorted(ING_HORAS)}")
    if bus_id is not None and bus_id not in user.buses:
        raise HTTPException(status_code=404, detail="Unidad no encontrada")
    buses = [bus_id] if bus_id else sorted(user.buses)
    hasta = datetime.now(UTC)
    desde = hasta - timedelta(hours=horas)
    filas = await repository.lecturas_ingenieria(db, buses, desde)
    alertas = await repository.recent_alerts(db, buses, desde, 5000)
    tanque = request.app.state.auth.settings.tanque_agua_l
    return ingenieria.analizar(filas, alertas, desde, hasta, ING_HORAS[horas], tanque)
