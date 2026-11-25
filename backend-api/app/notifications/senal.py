"""Unidades sin señal: detecta cuándo una unidad deja de enviar datos.

  - A los 15 min (SIN_SENAL_RESPONSABLE_S) se emite la alerta `sin_senal`: se guarda (bitácora y análisis de
    conectividad), va en vivo al dashboard y avisa al responsable (agrupado).
  - A la hora (SIN_SENAL_TECNICO_S) se avisa al técnico (`sin_senal_prolongada`, solo aviso: no se guarda).
Cada umbral avisa una vez por corte; en cuanto llega una lectura, se re-arma.

Al arrancar se siembra con la última recepción de cada unidad. Las que ya estaban sin señal no se vuelven a
avisar (un reinicio del backend no debe disparar avisos de cortes viejos).
"""

import asyncio
import logging
from collections.abc import Callable
from datetime import UTC, datetime

import asyncpg

from app.contracts import AlertEvent, LiveEnvelope
from app.notifications import policy

logger = logging.getLogger(__name__)

INTERVALO_S = 60
UMBRALES = (
    (policy.SIN_SENAL, policy.SIN_SENAL_RESPONSABLE_S),
    (policy.SIN_SENAL_PROLONGADA, policy.SIN_SENAL_TECNICO_S),
)


class VigilanteSenal:
    def __init__(self, umbrales: tuple[tuple[str, float], ...] = UMBRALES) -> None:
        self.umbrales = umbrales
        self._ultimo: dict[str, tuple[int, datetime]] = {}
        self._avisado: dict[str, set[str]] = {}

    def visto(self, bus_id: str, seq: int, cuando: datetime) -> None:
        """Llegó una lectura válida de la unidad."""
        self._ultimo[bus_id] = (seq, cuando)
        self._avisado.pop(bus_id, None)

    def sembrar(self, bus_id: str, seq: int, cuando: datetime, ahora: datetime) -> None:
        """Última recepción conocida al arrancar; los umbrales ya rebasados se dan por avisados."""
        self._ultimo[bus_id] = (seq, cuando)
        hueco = (ahora - cuando).total_seconds()
        self._avisado[bus_id] = {tipo for tipo, umbral in self.umbrales if hueco >= umbral}

    def revisar(self, ahora: datetime) -> list[AlertEvent]:
        out: list[AlertEvent] = []
        for bus_id, (seq, cuando) in self._ultimo.items():
            hueco = (ahora - cuando).total_seconds()
            avisado = self._avisado.setdefault(bus_id, set())
            for tipo, umbral in self.umbrales:
                if hueco < umbral or tipo in avisado:
                    continue
                avisado.add(tipo)
                minutos = int(hueco // 60)
                out.append(
                    AlertEvent(
                        bus_id=bus_id,
                        seq=seq,
                        tipo=tipo,
                        severidad="advertencia",
                        valor=float(minutos),
                        creada_en=ahora,
                        mensaje=f"Sin datos de la unidad desde hace {minutos} min",
                    )
                )
        return out


async def vigilar(
    vigilante: VigilanteSenal,
    db,
    ws,
    notificar: Callable[[AlertEvent], None] | None = None,
    intervalo_s: float = INTERVALO_S,
) -> None:
    """Tarea de fondo: cada `intervalo_s` revisa qué unidades dejaron de reportar."""
    from app.db import repository

    while True:
        await asyncio.sleep(intervalo_s)
        for alerta in vigilante.revisar(datetime.now(UTC)):
            if alerta.tipo == policy.SIN_SENAL:
                if db is not None:
                    try:
                        await repository.insert_alert(db, alerta)
                    except (OSError, asyncpg.PostgresError) as exc:
                        logger.error("No se pudo guardar el aviso sin señal (%s)", type(exc).__name__)
                await ws.broadcast(LiveEnvelope(type="alert", data=alerta))
            if notificar is not None:
                notificar(alerta)
