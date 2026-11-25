"""Vida útil de los sensores (vista Posventa): cuánto se ha usado cada uno y cuándo conviene cambiarlo.

Cada sensor se mide en la unidad que da su hoja técnica:
  - DS18B20 (temperatura del A/C):  horas de operación  (100 % = 25 000 h)
  - HC-SR04 (nivel del sanitario):  lecturas            (100 % = 1 000 000)
  - HW-201  (puerta del sanitario): ciclos de apertura  (100 % = 300 000)

Semáforo (definido por el equipo):
  0–79 %  verde  · operación normal
  80–89 % ámbar  · aviso preventivo: programar revisión o cambio en el próximo servicio
  90 %+   rojo   · cambio prioritario

Al cruzar el 80 % y el 90 % se genera UNA alerta por componente (advertencia y crítica). Pasan por el mismo
camino que las demás: bitácora, tiempo real y notificaciones al responsable de la empresa (Posventa).
"""

import asyncio
import logging
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal

import asyncpg

from app.contracts import AlertEvent, LiveEnvelope, Severidad

logger = logging.getLogger(__name__)

Estado = Literal["verde", "ambar", "rojo"]
UMBRAL_AMBAR = 80.0
UMBRAL_ROJO = 90.0
INTERVALO_S = 300
ESPERA_INICIAL_S = 60


@dataclass(frozen=True)
class Catalogo:
    nombre: str
    modelo: str
    unidad: Literal["horas", "lecturas", "ciclos"]
    vida_nominal: float


CATALOGO: dict[str, Catalogo] = {
    "ac_temp_c": Catalogo("Temperatura del A/C", "DS18B20", "horas", 25_000),
    "wc_nivel_pct": Catalogo("Nivel del sanitario", "HC-SR04", "lecturas", 1_000_000),
    "wc_puerta_abierta": Catalogo("Puerta del sanitario", "HW-201", "ciclos", 300_000),
}

# Severidad y texto de la alerta de cada nivel.
NIVELES: dict[Estado, tuple[Severidad, str]] = {
    "ambar": ("advertencia", "programar revisión o cambio en el próximo servicio"),
    "rojo": ("critica", "cambio prioritario"),
}


def estado_de(pct: float) -> Estado:
    if pct >= UMBRAL_ROJO:
        return "rojo"
    return "ambar" if pct >= UMBRAL_AMBAR else "verde"


def tipo_alerta(nivel: Estado, sensor: str) -> str:
    return f"vida_util_{nivel}_{sensor}"


def calcular(fila: dict, ahora: datetime | None = None) -> dict:
    """Fila de BD (componente + uso medido) -> estado de vida útil para la API."""
    ahora = ahora or datetime.now(UTC)
    nominal = float(fila["vida_nominal"])
    uso = float(fila["uso_inicial"]) + float(fila["uso_medido"] or 0)
    pct = round(100 * uso / nominal, 1)
    # Ritmo de uso de la unidad: promedio de los últimos 7 días con datos (mínimo 1 h de datos).
    dias = float(fila["dias_ventana"] or 0)
    ritmo = float(fila["uso_ventana"] or 0) / dias if dias >= 1 / 24 else None
    restante = max(nominal - uso, 0)
    dias_restantes = None
    if restante == 0:
        dias_restantes = 0.0
    elif ritmo:
        dias_restantes = restante / ritmo
    cat = CATALOGO.get(fila["sensor"])
    return {
        "id": fila["id"],
        "bus_id": fila["bus_id"],
        "sensor": fila["sensor"],
        "nombre": cat.nombre if cat else fila["sensor"],
        "modelo": fila["modelo"],
        "unidad": fila["unidad"],
        "vida_nominal": nominal,
        "uso": round(uso, 1),
        "pct": pct,
        "estado": estado_de(pct),
        "ritmo_dia": round(ritmo, 1) if ritmo is not None else None,
        "dias_restantes": round(dias_restantes, 1) if dias_restantes is not None else None,
        "fecha_estimada": (ahora + timedelta(days=dias_restantes)).date().isoformat()
        if dias_restantes is not None and dias_restantes < 36_500 else None,
        "instalado_en": fila["instalado_en"],
        "avisos": sorted(fila["avisos"] or []),
    }


def alertas_pendientes(c: dict, ultimo_seq: int, ahora: datetime) -> list[AlertEvent]:
    """Alertas de vida útil que corresponde emitir para un componente y que aún no se emitieron."""
    if c["estado"] == "verde":
        return []
    # Si ya está en rojo y nunca avisó en ámbar, basta con el aviso rojo.
    nivel: Estado = c["estado"]
    tipo = tipo_alerta(nivel, c["sensor"])
    if tipo in c["avisos"]:
        return []
    severidad, accion = NIVELES[nivel]
    cuando = ""
    if c["dias_restantes"] and c["dias_restantes"] > 0:
        cuando = f"; al ritmo actual llega al 100 % en ~{c['dias_restantes']:.0f} días"
    return [
        AlertEvent(
            bus_id=c["bus_id"], seq=ultimo_seq, tipo=tipo, severidad=severidad, valor=c["pct"],
            creada_en=ahora,
            mensaje=f"{c['nombre']} ({c['modelo']}) al {c['pct']:.0f} % de su vida útil: {accion}{cuando}",
        )
    ]


async def revisar(db, ws, notificar: Callable[[AlertEvent], None] | None = None) -> list[AlertEvent]:
    """Una pasada: calcula la vida útil de todos los componentes y emite las alertas de umbral nuevas."""
    from app.db import repository

    ahora = datetime.now(UTC)
    filas = await repository.vida_util(db, None)
    emitidas: list[AlertEvent] = []
    for fila in filas:
        c = calcular(fila, ahora)
        for alerta in alertas_pendientes(c, int(fila["ultimo_seq"] or 0), ahora):
            await repository.insert_alert(db, alerta)
            await ws.broadcast(LiveEnvelope(type="alert", data=alerta))
            if notificar is not None:
                notificar(alerta)
            emitidas.append(alerta)
    if emitidas:
        logger.info("Vida útil: %d avisos nuevos", len(emitidas))
    return emitidas


async def vigilar(
    db, ws, notificar: Callable[[AlertEvent], None] | None = None, intervalo_s: int = INTERVALO_S
) -> None:
    """Tarea de fondo: revisa la vida útil cada `intervalo_s`. Sin la tabla (BD sin migrar) reintenta.

    La primera revisión espera `ESPERA_INICIAL_S`: el backend y el notificador arrancan juntos y, si el aviso
    sale antes de que el notificador responda, no llega por push ni correo (y no se vuelve a emitir).
    """
    await asyncio.sleep(ESPERA_INICIAL_S)
    while True:
        try:
            await revisar(db, ws, notificar)
        except asyncpg.UndefinedTableError:
            logger.warning("Falta database/init/09_vida_util.sql; no se calcula la vida útil")
        except (OSError, asyncpg.PostgresError) as exc:
            logger.error("No se pudo revisar la vida útil (%s)", type(exc).__name__)
        await asyncio.sleep(intervalo_s)
