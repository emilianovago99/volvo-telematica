"""Reglas de alertas de carrocería. ESQUELETO: umbrales iniciales, lógica pendiente."""

from dataclasses import dataclass

from app.contracts import AlertEvent, TelemetryMessage


@dataclass(frozen=True)
class Thresholds:
    ac_temp_max_c: float = 28.0
    ac_temp_min_c: float = 16.0
    wc_nivel_min_pct: float = 15.0
    wc_puerta_abierta_max_s: int = 600
    luz_min_lux: float = 50.0


def evaluate(msg: TelemetryMessage, t: Thresholds = Thresholds()) -> list[AlertEvent]:
    """Devuelve las alertas disparadas por una lectura."""
    return []  # TODO(backend): implementar reglas (incluye reglas con estado, p.ej. puerta abierta > N s)
