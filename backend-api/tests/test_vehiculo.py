"""Bloque opcional `vehiculo` (FMS Gateway, solo escucha): contrato, firma y persistencia."""

import json
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace

import asyncpg
import pytest

from app.contracts import TelemetryMessage
from app.db import repository
from app.security.pipeline import MessageRejected, validate_message
from app.security.replay import ReplayGuard
from app.security.signing import compute_signature

VECTORS = Path(__file__).resolve().parents[2] / "shared/contracts/test-vectors"
TOPIC = "volvo/buses/VOLVO-9800-01/telemetry"
NOW = datetime(2026, 11, 23, 23, 30, 5, tzinfo=UTC)
VEC = json.loads((VECTORS / "telemetry_valid_fms.json").read_text(encoding="utf-8"))
KEYS = {"VOLVO-9800-01": bytes.fromhex(VEC["key_hex"])}


def _firmado(**cambios) -> bytes:
    msg = {k: v for k, v in VEC["message"].items() if k != "signature"}
    for k, v in cambios.items():
        if v is ...:
            msg.pop(k, None)
        else:
            msg[k] = v
    msg["signature"] = compute_signature(msg, KEYS["VOLVO-9800-01"])
    return json.dumps(msg).encode()


def _validar(raw: bytes) -> TelemetryMessage:
    return validate_message(TOPIC, raw, KEYS, ReplayGuard(), now=NOW)


def _code(raw: bytes) -> str:
    with pytest.raises(MessageRejected) as exc:
        _validar(raw)
    return exc.value.code


def test_vector_compartido_con_fms_es_valido():
    msg = _validar(json.dumps(VEC["message"]).encode())
    assert msg.vehiculo is not None
    assert msg.vehiculo.velocidad_kmh == 50.0
    assert msg.vehiculo.puertas_abiertas is False


def test_sin_bloque_vehiculo_sigue_valido():
    assert _validar(_firmado(vehiculo=...)).vehiculo is None


def test_bloque_parcial_aceptado():
    msg = _validar(_firmado(vehiculo={"velocidad_kmh": 0, "puertas_abiertas": True}))
    assert msg.vehiculo.motor_horas is None


@pytest.mark.parametrize(
    "vehiculo",
    [
        pytest.param(None, id="null"),
        pytest.param({}, id="vacio"),
        pytest.param({"velocidad_kmh": None}, id="dato-null"),
        pytest.param({"velocidad_kmh": 50, "vin": "YV3..."}, id="fuera-de-lista"),
        pytest.param({"velocidad_kmh": 251}, id="fuera-de-rango"),
        pytest.param({"temp_exterior_c": -60}, id="temp-imposible"),
        pytest.param({"puertas_abiertas": 1}, id="tipo-incorrecto"),
    ],
)
def test_bloque_vehiculo_invalido_rechazado(vehiculo):
    assert _code(_firmado(vehiculo=vehiculo)) == "esquema_invalido"


def test_firma_cubre_el_bloque_del_fms():
    raw = json.loads(json.dumps(VEC["message"]))
    raw["vehiculo"]["velocidad_kmh"] = 0.0  # alguien cambia el dato del FMS en el camino
    assert _code(json.dumps(raw).encode()) == "firma_invalida"


# ---------------------------------------------------------------- Persistencia


class Pool:
    def __init__(self, falla_primera: Exception | None = None):
        self.calls: list[tuple[str, tuple]] = []
        self.falla = falla_primera

    async def execute(self, sql, *args):
        self.calls.append((sql, args))
        if self.falla is not None:
            error, self.falla = self.falla, None
            raise error


def _msg(**cambios) -> TelemetryMessage:
    return TelemetryMessage.model_validate(json.loads(_firmado(**cambios)))


async def test_insert_guarda_columnas_veh():
    db = SimpleNamespace(writer=Pool())
    await repository.insert_telemetry(db, _msg())
    sql, args = db.writer.calls[0]
    assert "veh_velocidad_kmh" in sql and "veh_puertas_abiertas" in sql
    assert sql.count("$") == len(args)


async def test_insert_sin_fms_no_toca_columnas_veh():
    db = SimpleNamespace(writer=Pool())
    await repository.insert_telemetry(db, _msg(vehiculo=...))
    assert "veh_" not in db.writer.calls[0][0]


async def test_bd_sin_migrar_guarda_los_sensores():
    db = SimpleNamespace(writer=Pool(asyncpg.UndefinedColumnError("veh_velocidad_kmh")))
    await repository.insert_telemetry(db, _msg())
    assert len(db.writer.calls) == 2
    assert "veh_" not in db.writer.calls[1][0]


def test_esquema_json_y_modelo_coinciden():
    schema = json.loads((VECTORS.parent / "telemetry.schema.json").read_text(encoding="utf-8"))
    assert set(schema["properties"]["vehiculo"]["properties"]) == set(repository.VEHICULO_FIELDS)
