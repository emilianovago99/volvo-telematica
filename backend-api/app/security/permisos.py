"""Permisos de vista: qué paneles del dashboard ve cada rol de cada empresa.

Jerarquía:
  - tecnico:     ve todo; otorga permisos a responsables y choferes de cualquier empresa.
  - responsable: otorga permisos a los choferes de SU empresa.
  - chofer:      no otorga.
Cada usuario personaliza su panel (orden, ancho, ocultar) dentro de lo que se le otorgó.

Catálogo espejo de frontend-dashboard/src/lib/layout.ts (WIDGETS): mantener sincronizados.
"""

from dataclasses import dataclass
from typing import Literal

from app.security.auth import Principal

RolOtorgable = Literal["responsable", "chofer"]

WIDGETS_FLOTA = ("kpis", "alertas_tiempo", "alertas_tipo", "matriz", "ranking", "bitacora", "vida_util")
WIDGETS_UNIDAD = ("alertas", "tendencias", "historico", "estadisticas", "cobertura", "desgaste", "vehiculo")
# Solo técnicos, nunca otorgables: contienen datos controlados por atacantes o de todas las empresas.
WIDGETS_TECNICO = ("ciberseguridad", "empresas", "ingenieria", "modelos", "vida_resumen")
# "inicio" (resumen) no se otorga: siempre lo ve técnico y responsable (lib/layout.ts, `siempre`).

# Lo que se le PUEDE otorgar a cada rol (el chofer no tiene vista de flota).
OTORGABLES: dict[str, tuple[str, ...]] = {
    "responsable": WIDGETS_FLOTA + WIDGETS_UNIDAD,
    "chofer": WIDGETS_UNIDAD,
}
POR_DEFECTO: dict[str, tuple[frozenset[str], bool]] = {
    "responsable": (frozenset(WIDGETS_FLOTA + WIDGETS_UNIDAD), True),
    "chofer": (frozenset({"alertas", "cobertura"}), False),
}
# Paneles que usan el histórico agregado (GET /api/buses/{id}/resumen).
WIDGETS_RESUMEN = frozenset({"historico", "estadisticas", "cobertura"})
# Paneles de vida útil de los sensores (GET /api/vida-util).
WIDGETS_VIDA_UTIL = frozenset({"vida_util", "desgaste", "vida_resumen"})


@dataclass(frozen=True)
class Permisos:
    widgets: frozenset[str]
    exportar: bool

    def a_dict(self) -> dict:
        return {"widgets": sorted(self.widgets), "exportar": self.exportar}


TODO = Permisos(frozenset(WIDGETS_FLOTA + WIDGETS_UNIDAD + WIDGETS_TECNICO), True)


def por_defecto(rol: str) -> Permisos:
    widgets, exportar = POR_DEFECTO[rol]
    return Permisos(widgets, exportar)


async def por_empresa(db, empresa_id: str, rol: str) -> Permisos:
    """Permisos vigentes del rol en una empresa, limitados al catálogo otorgable."""
    from app.db import repository

    permitidos = set(OTORGABLES[rol])
    for fila in await repository.permisos_vista(db, [empresa_id]):
        if fila["rol"] == rol:
            return Permisos(
                frozenset(w for w in fila["widgets"] if w in permitidos),
                bool(fila["exportar"]),
            )
    return por_defecto(rol)


def empresa_del_usuario(p: Principal) -> str | None:
    """Responsable y chofer pertenecen a una sola empresa."""
    return p.empresas[0].id if p.role != "tecnico" and p.empresas else None


def puede_otorgar(editor: Principal, empresa_id: str, rol: str) -> bool:
    if rol not in OTORGABLES:
        return False
    if editor.role == "tecnico":
        return True
    if editor.role == "responsable":
        return rol == "chofer" and empresa_id == empresa_del_usuario(editor)
    return False


def roles_otorgables(editor: Principal) -> tuple[str, ...]:
    return {"tecnico": ("responsable", "chofer"), "responsable": ("chofer",)}.get(editor.role, ())


async def efectivos(db, principal: Principal) -> Permisos:
    """Permisos vigentes del usuario. Sin BD o sin fila: los por defecto de su rol."""
    if principal.role == "tecnico":
        return TODO
    if principal.role not in OTORGABLES:
        return Permisos(frozenset(), False)
    empresa = empresa_del_usuario(principal)
    if db is None or empresa is None:
        return por_defecto(principal.role)
    from app.db import repository  # import diferido: evita ciclo con app.db

    base = await por_empresa(db, empresa, principal.role)
    cuenta = await repository.permisos_cuenta(db, principal.subject)
    if (
        cuenta and cuenta["empresa_id"] == empresa and cuenta["rol"] == principal.role
        and cuenta["widgets"] is not None
    ):
        permitidos = set(OTORGABLES[principal.role])
        return Permisos(
            frozenset(w for w in (cuenta["widgets"] or ()) if w in permitidos and w in base.widgets),
            bool(cuenta["exportar"]) and base.exportar,
        )
    return base
