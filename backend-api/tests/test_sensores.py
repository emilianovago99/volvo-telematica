"""Catálogo de sensores opcional y cerrado (docs/sensores-configurables.md)."""

import json
from datetime import UTC, datetime

import pytest

from app.security.pipeline import MessageRejected, validate_message
from app.security.replay import ReplayGuard
from app.security.signing import compute_signature

TOPIC = "volvo/buses/VOLVO-9800-01/telemetry"
NOW = datetime(2026, 11, 23, 23, 30, 5, tzinfo=UTC)


@pytest.fixture
def keys(vector):
    return {"VOLVO-9800-01": bytes.fromhex(vector["key_hex"])}


def _firmado(vector, keys, sensores) -> bytes:
    msg = {k: v for k, v in vector["message"].items() if k != "signature"}
    msg["sensores"] = sensores
    msg["signature"] = compute_signature(msg, keys["VOLVO-9800-01"])
    return json.dumps(msg).encode()


def _code(raw, keys) -> str:
    with pytest.raises(MessageRejected) as exc:
        validate_message(TOPIC, raw, keys, ReplayGuard(), now=NOW)
    return exc.value.code


def test_prototipo_tres_sensores_aceptado(vector_prototipo, keys):
    raw = json.dumps(vector_prototipo["message"]).encode()
    msg = validate_message(TOPIC, raw, keys, ReplayGuard(), now=NOW)
    assert msg.sensores.instalados() == {"ac_temp_c": 22.0, "wc_nivel_pct": 64.5, "wc_puerta_abierta": True}
    assert msg.sensores.luz_interior_lux is None


def test_sensor_nuevo_del_catalogo_aceptado(vector, keys):
    raw = _firmado(vector, keys, {"cabina_co2_ppm": 850, "extintor_presion_ok": True})
    msg = validate_message(TOPIC, raw, keys, ReplayGuard(), now=NOW)
    assert msg.sensores.instalados() == {"cabina_co2_ppm": 850, "extintor_presion_ok": True}


@pytest.mark.parametrize(
    "sensores",
    [
        pytest.param({}, id="sin-sensores"),
        pytest.param({"ac_temp_c": None}, id="null-explicito"),
        pytest.param({"ac_temp_c": 22.0, "gps_lat": 19.4}, id="fuera-del-catalogo"),
        pytest.param({"cabina_co2_ppm": 20000}, id="fuera-de-rango"),
        pytest.param({"extintor_presion_ok": "si"}, id="tipo-incorrecto"),
    ],
)
def test_sensores_invalidos_rechazados(vector, keys, sensores):
    assert _code(_firmado(vector, keys, sensores), keys) == "esquema_invalido"
