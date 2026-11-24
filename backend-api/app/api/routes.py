"""Endpoints REST (prefijo /api, enrutado por nginx). ESQUELETO."""

from fastapi import APIRouter

router = APIRouter(prefix="/api")


@router.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


# TODO(backend): GET /api/buses                         -> lista de buses (dashboard_reader)
# TODO(backend): GET /api/buses/{bus_id}/telemetry      -> tendencias (?desde=&hasta=&limite=)
# TODO(backend): GET /api/alerts                         -> alertas recientes
# TODO(backend): GET /api/security-events                -> bitácora de ciberseguridad
# TODO(seguridad): autenticación de operadores del dashboard (ver docs/limitaciones.md)
