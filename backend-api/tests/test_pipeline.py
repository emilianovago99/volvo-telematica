import json
from datetime import UTC, datetime, timedelta

import pytest

from app.security.pipeline import MessageRejected, validate_message
from app.security.replay import ReplayGuard
from app.security.signing import compute_signature

TOPIC = "volvo/buses/VOLVO-9800-01/telemetry"
NOW = datetime(2026, 11, 23, 23, 30, 5, tzinfo=UTC)


@pytest.fixture
def keys(vector):
    return {"VOLVO-9800-01": bytes.fromhex(vector["key_hex"])}


def _raw(msg: dict) -> bytes:
    return json.dumps(msg).encode()


def _resign(msg: dict, keys) -> dict:
    msg = {k: v for k, v in msg.items() if k != "signature"}
    msg["signature"] = compute_signature(msg, keys["VOLVO-9800-01"])
    return msg


def _code(topic, raw, keys, guard, now=NOW) -> str:
    with pytest.raises(MessageRejected) as exc:
        validate_message(topic, raw, keys, guard, now=now)
    return exc.value.code


def test_valid_message_accepted(vector, keys):
    msg = validate_message(TOPIC, _raw(vector["message"]), keys, ReplayGuard(), now=NOW)
    assert msg.seq == 1


def test_malformed(keys):
    assert _code(TOPIC, b"{no-json", keys, ReplayGuard()) == "payload_malformado"
    assert _code(TOPIC, b"x" * 5000, keys, ReplayGuard()) == "payload_malformado"


def test_extra_field_rejected(vector, keys):  # minimización de datos
    msg = _resign({**vector["message"], "gps": [19.4, -99.1]}, keys)
    assert _code(TOPIC, _raw(msg), keys, ReplayGuard()) == "esquema_invalido"


def test_topic_spoofing(vector, keys):
    assert _code("volvo/buses/OTRO-BUS/telemetry", _raw(vector["message"]), keys, ReplayGuard()) \
        == "topico_no_coincide"


def test_unknown_bus(vector):
    assert _code(TOPIC, _raw(vector["message"]), {}, ReplayGuard()) == "bus_desconocido"


def test_bad_signature(vector, keys):
    msg = {**vector["message"], "signature": "0" * 64}
    assert _code(TOPIC, _raw(msg), keys, ReplayGuard()) == "firma_invalida"


def test_stale_and_future(vector, keys):
    raw = _raw(vector["message"])
    assert _code(TOPIC, raw, keys, ReplayGuard(), now=NOW + timedelta(seconds=60)) == "fuera_de_ventana"
    assert _code(TOPIC, raw, keys, ReplayGuard(), now=NOW - timedelta(seconds=60)) == "fuera_de_ventana"


def test_replay_seq(vector, keys):
    guard = ReplayGuard()
    msg = validate_message(TOPIC, _raw(vector["message"]), keys, guard, now=NOW)
    guard.commit(msg.bus_id, msg.seq, msg.nonce, now=NOW)
    assert _code(TOPIC, _raw(vector["message"]), keys, guard) == "replay_seq"


def test_replay_nonce_with_new_seq(vector, keys):
    guard = ReplayGuard()
    guard.commit("VOLVO-9800-01", 1, vector["message"]["nonce"], now=NOW)
    msg = _resign({**vector["message"], "seq": 2}, keys)
    assert _code(TOPIC, _raw(msg), keys, guard) == "replay_nonce"


def test_forged_message_does_not_burn_seq(vector, keys):
    guard = ReplayGuard()
    forged = {**vector["message"], "seq": 999, "signature": "f" * 64}
    _code(TOPIC, _raw(forged), keys, guard)
    validate_message(TOPIC, _raw(vector["message"]), keys, guard, now=NOW)  # seq=1 sigue siendo válido
