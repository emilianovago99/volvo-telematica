"""Modelos Pydantic del contrato compartido (ver shared/contracts/README.md).

Mantener sincronizado con shared/contracts/telemetry.schema.json.
"""

from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StrictBool, StrictInt, model_validator

BUS_ID_PATTERN = r"^[A-Z0-9][A-Z0-9-]{2,31}$"
TOPIC_PREFIX = "volvo/buses/"
TOPIC_SUFFIX = "/telemetry"

Number = Annotated[float, Field(allow_inf_nan=False)]


class Sensores(BaseModel):
    """Catálogo CERRADO de sensores de carrocería (ver docs/sensores-configurables.md).

    Cada unidad envía solo los sensores que tiene instalados (mínimo uno). Un sensor no instalado se
    OMITE: `null` explícito se rechaza, igual que cualquier clave fuera del catálogo (extra="forbid").
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    # Prototipo (los que envía hoy el Arduino UNO Q)
    ac_temp_c: Annotated[Number, Field(ge=-40, le=85)] | None = None
    wc_nivel_pct: Annotated[Number, Field(ge=0, le=100)] | None = None
    wc_puerta_abierta: StrictBool | None = None
    # Resto del catálogo
    luz_interior_lux: Annotated[Number, Field(ge=0, le=100_000)] | None = None
    cabina_temp_c: Annotated[Number, Field(ge=-40, le=85)] | None = None
    cabina_humedad_pct: Annotated[Number, Field(ge=0, le=100)] | None = None
    cabina_co2_ppm: Annotated[Number, Field(ge=0, le=10_000)] | None = None
    wc_agua_pct: Annotated[Number, Field(ge=0, le=100)] | None = None
    extintor_presion_ok: StrictBool | None = None
    salida_emergencia_abierta: StrictBool | None = None

    @model_validator(mode="before")
    @classmethod
    def _sin_nulos(cls, data: Any) -> Any:
        if isinstance(data, dict) and any(v is None for v in data.values()):
            raise ValueError("un sensor no instalado se omite; null no es un valor válido")
        return data

    @model_validator(mode="after")
    def _al_menos_uno(self) -> "Sensores":
        if all(getattr(self, name) is None for name in type(self).model_fields):
            raise ValueError("la lectura debe incluir al menos un sensor")
        return self

    def instalados(self) -> dict[str, float | bool]:
        """Solo los sensores presentes en la lectura."""
        return self.model_dump(exclude_none=True)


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


# ---------------------------------------------------------------- Presentación de empresas

COLORES_EMPRESA = ("azul", "naranja", "aqua", "amarillo", "magenta", "violeta")
ColorEmpresa = Literal["azul", "naranja", "aqua", "amarillo", "magenta", "violeta"]


class EmpresaPerfil(BaseModel):
    """Nombre visible, abreviatura y color compartidos (telematica.empresas_perfil). None = por defecto."""

    id: str
    nombre: str | None = None
    abrev: str | None = None
    color: ColorEmpresa | None = None
    actualizado_en: datetime | None = None
    actualizado_por: str | None = None


class EmpresaPerfilCambio(BaseModel):
    """Cuerpo de PATCH /api/empresas/{id}.

    Un campo en null vuelve a su valor por defecto; omitido = sin cambio.
    """

    model_config = ConfigDict(extra="forbid")

    nombre: Annotated[str, Field(min_length=1, max_length=40, pattern=r"^[^\x00-\x1f\x7f]+$")] | None = None
    abrev: Annotated[str, Field(pattern=r"^[A-Z0-9]{1,4}$")] | None = None
    color: ColorEmpresa | None = None

    @model_validator(mode="before")
    @classmethod
    def _normalizar(cls, data: Any) -> Any:
        if isinstance(data, dict):
            data = dict(data)
            if isinstance(data.get("nombre"), str):
                data["nombre"] = " ".join(data["nombre"].split()) or None
            if isinstance(data.get("abrev"), str):
                data["abrev"] = data["abrev"].strip().upper() or None
        return data


class LiveEnvelope(BaseModel):
    type: Literal["telemetry", "alert", "security_event", "empresa"]
    data: TelemetryEvent | AlertEvent | SecurityEvent | EmpresaPerfil
