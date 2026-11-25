"""Modelos Pydantic del contrato compartido (ver shared/contracts/README.md).

Mantener sincronizado con shared/contracts/telemetry.schema.json.
"""

import base64
import binascii
import struct
from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictInt,
    field_validator,
    model_validator,
)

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


class Vehiculo(BaseModel):
    """Datos del autobús leídos del FMS Gateway de Volvo (ACEA Bus FMS v4) en modo SOLO ESCUCHA.

    Opcional: una unidad sin conexión al FMS no envía el bloque. Igual que `sensores`, cada dato que el
    gateway no entregue (o que quedó viejo) se OMITE; `null` y claves fuera de la lista se rechazan.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    # Rangos físicos plausibles para un autobús (el dispositivo descarta lo que caiga fuera antes de enviar).
    velocidad_kmh: Annotated[Number, Field(ge=0, le=200)] | None = None        # CCVS (PGN 65265)
    motor_rpm: Annotated[Number, Field(ge=0, le=5_000)] | None = None          # EEC1 (PGN 61444)
    puertas_abiertas: StrictBool | None = None                                # DC1 (PGN 65102)
    odometro_km: Annotated[Number, Field(ge=0, le=10_000_000)] | None = None   # VDHR (PGN 65217)
    motor_horas: Annotated[Number, Field(ge=0, le=1_000_000)] | None = None    # HOURS (PGN 65253)
    temp_exterior_c: Annotated[Number, Field(ge=-50, le=80)] | None = None     # AMB (PGN 65269)

    @model_validator(mode="before")
    @classmethod
    def _sin_nulos(cls, data: Any) -> Any:
        if isinstance(data, dict) and any(v is None for v in data.values()):
            raise ValueError("un dato no disponible se omite; null no es un valor válido")
        return data

    @model_validator(mode="after")
    def _al_menos_uno(self) -> "Vehiculo":
        if all(getattr(self, name) is None for name in type(self).model_fields):
            raise ValueError("el bloque vehiculo debe incluir al menos un dato; sin datos se omite")
        return self


class TelemetryMessage(BaseModel):
    """Payload v1 publicado en volvo/buses/{bus_id}/telemetry."""

    model_config = ConfigDict(extra="forbid", frozen=True)  # minimización: ningún campo extra

    bus_id: Annotated[str, Field(pattern=BUS_ID_PATTERN)]
    seq: Annotated[StrictInt, Field(ge=1)]
    timestamp: AwareDatetime
    nonce: Annotated[str, Field(pattern=r"^[0-9a-f]{8,64}$")]
    signature: Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]
    sensores: Sensores
    vehiculo: Vehiculo | None = None

    @model_validator(mode="before")
    @classmethod
    def _vehiculo_sin_null(cls, data: Any) -> Any:
        if isinstance(data, dict) and "vehiculo" in data and data["vehiculo"] is None:
            raise ValueError("sin datos del FMS se omite el bloque vehiculo; null no es válido")
        return data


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
    vehiculo: Vehiculo | None = None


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


# ---------------------------------------------------------------- Estilo visual de los autobuses (gemelo 3D)

ColorHex = Annotated[str, Field(pattern=r"^#[0-9a-fA-F]{6}$")]
ARTE_MAX_BYTES = 400_000  # PNG del arte del costado
ARTE_MAX_CHARS = 22 + (ARTE_MAX_BYTES * 4) // 3 + 4  # en base64 dentro de un data URL
EstiloBase = Literal["tec-laguna", "omnibus", "generica"]


class EstiloBus(BaseModel):
    """Librea del autobús. `base` aporta lo que no se personaliza (vidrios, rines)."""

    model_config = ConfigDict(extra="forbid")

    base: EstiloBase
    alta: ColorHex  # parte alta de la carrocería
    baja: ColorHex  # faldón y cintura
    linea: ColorHex  # línea a lo largo del costado
    linea_altura: Literal["media", "alta"]
    franjas: Annotated[list[ColorHex], Field(max_length=3)] = Field(default_factory=list)
    trim: ColorHex  # pilares, marcos, defensas
    aire: ColorHex  # carcasa del A/C del techo
    letrero: ColorHex  # letrero de ruta
    rotulacion: ColorHex  # rotulación VOLVO
    escudo: bool = False  # escudo de los Gatos Negros
    # Arte del costado (dibujo a mano alzada, logo, texto): PNG en data URL, transparente donde no hay dibujo.
    arte: Annotated[str, Field(max_length=ARTE_MAX_CHARS)] | None = None

    @field_validator("arte")
    @classmethod
    def _arte_png(cls, v: str | None) -> str | None:
        """Solo un PNG real y acotado: se comprueba la firma, el encabezado IHDR y las dimensiones.
        Nunca SVG ni otros formatos (podrían llevar código)."""
        if v is None:
            return None
        prefijo = "data:image/png;base64,"
        if not v.startswith(prefijo):
            raise ValueError("el arte debe ser una imagen PNG")
        try:
            datos = base64.b64decode(v[len(prefijo):], validate=True)
        except (binascii.Error, ValueError):
            raise ValueError("PNG mal codificado") from None
        if len(datos) > ARTE_MAX_BYTES:
            raise ValueError("el arte pesa demasiado")
        if len(datos) < 33 or datos[:8] != b"\x89PNG\r\n\x1a\n" or datos[12:16] != b"IHDR":
            raise ValueError("no es un PNG válido")
        ancho, alto = struct.unpack(">II", datos[16:24])
        if not (1 <= ancho <= 2048 and 1 <= alto <= 512):
            raise ValueError("dimensiones del arte fuera de rango (máx. 2048×512)")
        return v

    @model_validator(mode="after")
    def _minusculas(self) -> "EstiloBus":
        for campo in ("alta", "baja", "linea", "trim", "aire", "letrero", "rotulacion"):
            object.__setattr__(self, campo, getattr(self, campo).lower())
        object.__setattr__(self, "franjas", [c.lower() for c in self.franjas])
        return self


NombreEstilo = Annotated[str, Field(min_length=1, max_length=60, pattern=r"^[^\x00-\x1f\x7f]+$")]


def _limpiar_nombre(v: Any) -> Any:
    return " ".join(v.split()) if isinstance(v, str) else v


class EstiloCrear(BaseModel):
    """POST /api/estilos/biblioteca. `empresa_id` solo lo puede elegir un técnico (None = todas las empresas);
    el estilo de un responsable siempre es de su empresa."""

    model_config = ConfigDict(extra="forbid")

    nombre: NombreEstilo
    estilo: EstiloBus
    empresa_id: str | None = None

    _nombre = field_validator("nombre", mode="before")(_limpiar_nombre)


class EstiloEditar(BaseModel):
    """PUT /api/estilos/biblioteca/{id}: cambia el nombre, el estilo o ambos (lo omitido no cambia)."""

    model_config = ConfigDict(extra="forbid")

    nombre: NombreEstilo | None = None
    estilo: EstiloBus | None = None

    _nombre = field_validator("nombre", mode="before")(_limpiar_nombre)


class AsignacionCambio(BaseModel):
    """PUT /api/estilos/{empresa|bus}/{ref}: qué estilo de la biblioteca usa (null = heredar)."""

    model_config = ConfigDict(extra="forbid")

    estilo_id: int | None


class EstilosCambiaron(BaseModel):
    """Aviso en vivo: los estilos cambiaron; el navegador vuelve a pedir GET /api/estilos.
    `empresas` = a quiénes afecta (None = a todas)."""

    empresas: list[str] | None = None


class LiveEnvelope(BaseModel):
    type: Literal["telemetry", "alert", "security_event", "empresa", "estilos"]
    data: TelemetryEvent | AlertEvent | SecurityEvent | EmpresaPerfil | EstilosCambiaron
