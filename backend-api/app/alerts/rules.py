"""Reglas de alertas de carrocería.

Umbrales espejo de frontend-dashboard/src/lib/sensors.ts (THRESHOLDS): mantener sincronizados.

Las reglas tienen estado por unidad (`AlertEngine`):
  - una alerta se emite al ENTRAR en la condición, no en cada lectura (sin esto, una lectura cada 5 s
    con CO₂ alto generaría 720 alertas por hora);
  - se re-arma solo cuando el valor vuelve a la normalidad CON MARGEN (histéresis): un CO₂ que oscila
    entre 1190 y 1210 ppm genera una alerta, no una cada vez que cruza 1200;
  - la puerta del sanitario solo alerta si lleva abierta más de `wc_puerta_abierta_max_s`
    (según el reloj del dispositivo, el mismo criterio que usa el dashboard).
Cada regla se evalúa SOLO si su sensor viene en la lectura (`msg.sensores.instalados()`).
"""

from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime

from app.contracts import AlertEvent, Severidad, TelemetryMessage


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
    # Histéresis: margen que debe recuperar el valor para re-armar la alerta.
    margen_temp_c: float = 1.0
    margen_pct: float = 5.0
    margen_lux: float = 10.0
    margen_co2_ppm: float = 100.0
    # extintor_presion_ok == False y salida_emergencia_abierta == True son alertas sin umbral.


@dataclass(frozen=True)
class Rule:
    tipo: str
    sensor: str
    severidad: Severidad
    cond: Callable[[float | bool, Thresholds], bool]
    mensaje: Callable[[float | bool, Thresholds], str]
    # True cuando el valor ya es normal con margen y la alerta puede volver a emitirse.
    # Por defecto (booleanos), en cuanto deja de cumplirse la condición.
    rearma: Callable[[float | bool, Thresholds], bool] | None = None


def _n(v: float | bool) -> float:
    return float(v)


RULES: tuple[Rule, ...] = (
    Rule("ac_temp_alta", "ac_temp_c", "advertencia",
         lambda v, t: _n(v) > t.ac_temp_max_c,
         lambda v, t: f"Aire acondicionado alto: {_n(v):.1f} °C (máx. {t.ac_temp_max_c:g} °C)",
         lambda v, t: _n(v) <= t.ac_temp_max_c - t.margen_temp_c),
    Rule("ac_temp_baja", "ac_temp_c", "advertencia",
         lambda v, t: _n(v) < t.ac_temp_min_c,
         lambda v, t: f"Aire acondicionado bajo: {_n(v):.1f} °C (mín. {t.ac_temp_min_c:g} °C)",
         lambda v, t: _n(v) >= t.ac_temp_min_c + t.margen_temp_c),
    Rule("wc_nivel_bajo", "wc_nivel_pct", "advertencia",
         lambda v, t: _n(v) < t.wc_nivel_min_pct,
         lambda v, t: f"Nivel del sanitario bajo: {_n(v):.0f} % (mín. {t.wc_nivel_min_pct:g} %)",
         lambda v, t: _n(v) >= t.wc_nivel_min_pct + t.margen_pct),
    Rule("luz_baja", "luz_interior_lux", "advertencia",
         lambda v, t: _n(v) < t.luz_min_lux,
         lambda v, t: f"Iluminación interior baja: {_n(v):.0f} lx (mín. {t.luz_min_lux:g} lx)",
         lambda v, t: _n(v) >= t.luz_min_lux + t.margen_lux),
    Rule("cabina_temp_alta", "cabina_temp_c", "advertencia",
         lambda v, t: _n(v) > t.cabina_temp_max_c,
         lambda v, t: f"Temperatura de cabina alta: {_n(v):.1f} °C (máx. {t.cabina_temp_max_c:g} °C)",
         lambda v, t: _n(v) <= t.cabina_temp_max_c - t.margen_temp_c),
    Rule("cabina_temp_baja", "cabina_temp_c", "advertencia",
         lambda v, t: _n(v) < t.cabina_temp_min_c,
         lambda v, t: f"Temperatura de cabina baja: {_n(v):.1f} °C (mín. {t.cabina_temp_min_c:g} °C)",
         lambda v, t: _n(v) >= t.cabina_temp_min_c + t.margen_temp_c),
    Rule("cabina_humedad_alta", "cabina_humedad_pct", "info",
         lambda v, t: _n(v) > t.cabina_humedad_max_pct,
         lambda v, t: f"Humedad de cabina alta: {_n(v):.0f} % (máx. {t.cabina_humedad_max_pct:g} %)",
         lambda v, t: _n(v) <= t.cabina_humedad_max_pct - t.margen_pct),
    Rule("cabina_humedad_baja", "cabina_humedad_pct", "info",
         lambda v, t: _n(v) < t.cabina_humedad_min_pct,
         lambda v, t: f"Humedad de cabina baja: {_n(v):.0f} % (mín. {t.cabina_humedad_min_pct:g} %)",
         lambda v, t: _n(v) >= t.cabina_humedad_min_pct + t.margen_pct),
    Rule("cabina_co2_alto", "cabina_co2_ppm", "advertencia",
         lambda v, t: _n(v) > t.cabina_co2_max_ppm,
         lambda v, t: f"CO₂ alto en cabina: {_n(v):.0f} ppm (máx. {t.cabina_co2_max_ppm:g} ppm); ventilar",
         lambda v, t: _n(v) <= t.cabina_co2_max_ppm - t.margen_co2_ppm),
    Rule("wc_agua_baja", "wc_agua_pct", "advertencia",
         lambda v, t: _n(v) < t.wc_agua_min_pct,
         lambda v, t: f"Agua del lavabo baja: {_n(v):.0f} % (mín. {t.wc_agua_min_pct:g} %)",
         lambda v, t: _n(v) >= t.wc_agua_min_pct + t.margen_pct),
    Rule("extintor_sin_presion", "extintor_presion_ok", "critica",
         lambda v, t: v is False,
         lambda v, t: "Extintor sin presión: reemplazar antes del siguiente servicio"),
    Rule("salida_emergencia_abierta", "salida_emergencia_abierta", "critica",
         lambda v, t: v is True,
         lambda v, t: "Salida de emergencia abierta"),
)

PUERTA_TIPO = "wc_puerta_abierta_prolongada"


@dataclass
class _BusAlertState:
    activas: set[str] = field(default_factory=set)
    puerta_abierta_desde: datetime | None = None


class AlertEngine:
    """Evalúa lecturas YA validadas y persistidas. Estado en memoria por unidad."""

    def __init__(self, thresholds: Thresholds | None = None) -> None:
        self.t = thresholds or Thresholds()
        self._buses: dict[str, _BusAlertState] = {}

    def evaluate(self, msg: TelemetryMessage, now: datetime | None = None) -> list[AlertEvent]:
        now = now or datetime.now(UTC)
        state = self._buses.setdefault(msg.bus_id, _BusAlertState())
        sensores = msg.sensores.instalados()
        disparadas: list[AlertEvent] = []

        def emitir(tipo: str, severidad: Severidad, mensaje: str, valor: float | None) -> None:
            disparadas.append(AlertEvent(
                bus_id=msg.bus_id, seq=msg.seq, tipo=tipo, severidad=severidad,
                mensaje=mensaje, valor=valor, creada_en=now,
            ))

        for rule in RULES:
            if rule.sensor not in sensores:
                continue  # sensor no instalado o sin lectura: no se evalúa ni se re-arma
            v = sensores[rule.sensor]
            if rule.cond(v, self.t):
                if rule.tipo not in state.activas:
                    state.activas.add(rule.tipo)
                    emitir(rule.tipo, rule.severidad, rule.mensaje(v, self.t),
                           None if isinstance(v, bool) else float(v))
            elif rule.rearma is None or rule.rearma(v, self.t):
                state.activas.discard(rule.tipo)

        if "wc_puerta_abierta" in sensores:
            if sensores["wc_puerta_abierta"]:
                state.puerta_abierta_desde = state.puerta_abierta_desde or msg.timestamp
                seg = (msg.timestamp - state.puerta_abierta_desde).total_seconds()
                if seg > self.t.wc_puerta_abierta_max_s and PUERTA_TIPO not in state.activas:
                    state.activas.add(PUERTA_TIPO)
                    emitir(PUERTA_TIPO, "advertencia",
                           f"Puerta del sanitario abierta {seg / 60:.0f} min "
                           f"(máx. {self.t.wc_puerta_abierta_max_s / 60:g} min)", round(seg))
            else:
                state.puerta_abierta_desde = None
                state.activas.discard(PUERTA_TIPO)

        return disparadas


UMBRALES = Thresholds()


def evaluate(msg: TelemetryMessage, t: Thresholds = UMBRALES) -> list[AlertEvent]:
    """Evaluación sin estado (cada condición activa genera alerta). Útil para pruebas puntuales."""
    return AlertEngine(t).evaluate(msg)
