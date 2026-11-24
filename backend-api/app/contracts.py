"""Modelos Pydantic del contrato compartido (ver shared/contracts/README.md).

Mantener sincronizado con shared/contracts/telemetry.schema.json.
"""

from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StrictBool, StrictInt

BUS_ID_PATTERN = r"^[A-Z0-9][A-Z0-9-]{2,31}$"
TOPIC_PREFIX = "volvo/buses/"
TOPIC_SUFFIX = "/telemetry"

Number = Annotated[float, Field(allow_inf_nan=False)]


class Sensores(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    ac_temp_c: Annotated[Number, Field(ge=-40, le=85)]
    wc_nivel_pct: Annotated[Number, Field(ge=0, le=100)]
    wc_puerta_abierta: StrictBool
    luz_interior_lux: Annotated[Number, Field(ge=0, le=100_000)]


class TelemetryMessage(BaseModel):
    """Payload v1 publicado en volvo/buses/{bus_id}/telemetry."""

    model_config = ConfigDict(extra="forbid", frozen=True)  # minimización: ningún campo extra

    bus_id: Annotated[str, Field(pattern=BUS_ID_PATTERN)]
    seq: Annotated[StrictInt, Field(ge=1)]
    timestamp: AwareDatetime
    nonce: Annotated[str, Field(pattern=r"^[0-9a-f]{8,64}$")]
    signature: Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]
    sensores: Sensores


def bus_id_from_topic(topic: str) -> str | None:
    if not (topic.startswith(TOPIC_PREFIX) and topic.endswith(TOPIC_SUFFIX)):
        return None
    middle = topic[len(TOPIC_PREFIX) : -len(TOPIC_SUFFIX)]
    return middle if middle and "/" not in middle else None


# ---------------------------------------------------------------- Eventos WebSocket (/ws/live)

Severidad = Literal["info", "advertencia", "critica"]


class TelemetryEvent(BaseModel):
    """Lo que se reenvía al navegador: sin signature ni nonce."""

    bus_id: str
    seq: int
    timestamp: datetime
    received_at: datetime
    sensores: Sensores


class AlertEvent(BaseModel):
    bus_id: str
    seq: int
    tipo: str
    severidad: Severidad
    mensaje: str
    valor: float | None = None
    creada_en: datetime


class SecurityEvent(BaseModel):
    tipo: str
    severidad: Severidad
    bus_id: str | None = None
    topico: str | None = None
    ocurrido_en: datetime
    detalle: dict[str, Any] = Field(default_factory=dict)


class LiveEnvelope(BaseModel):
    type: Literal["telemetry", "alert", "security_event"]
    data: TelemetryEvent | AlertEvent | SecurityEvent
