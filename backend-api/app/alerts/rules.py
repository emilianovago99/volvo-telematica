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
    cabina_temp_min_c: float = 16.0
    cabina_temp_max_c: float = 30.0
    cabina_humedad_min_pct: float = 30.0
    cabina_humedad_max_pct: float = 70.0
    cabina_co2_max_ppm: float = 1200.0
    wc_agua_min_pct: float = 15.0
    # extintor_presion_ok == False y salida_emergencia_abierta == True son alertas sin umbral.


def evaluate(msg: TelemetryMessage, t: Thresholds = Thresholds()) -> list[AlertEvent]:
    """Devuelve las alertas disparadas por una lectura."""
    # TODO(backend): implementar reglas (incluye reglas con estado, p.ej. puerta abierta > N s).
    # Cada regla se evalúa SOLO si su sensor viene en la lectura (msg.sensores.instalados()).
    return []
