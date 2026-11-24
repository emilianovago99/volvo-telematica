import json
import re
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from volvo_edge.publisher import build_message, create_sensor_source  # noqa: E402
from volvo_edge.sensors import (  # noqa: E402
    PROTOTIPO,
    McuBridgeSensors,
    SimulatedSensors,
    compute_frame_checksum,
    parse_serial_frame,
)
from volvo_edge.seq_store import SeqStore  # noqa: E402
from volvo_edge.signing import verify_signature  # noqa: E402

SCHEMA = json.loads((ROOT.parent / "shared/contracts/telemetry.schema.json").read_text(encoding="utf-8"))


def _make_frame(temp: str, nivel: str, puerta: str, tag: str = "VOLVO") -> str:
    body = f"{tag},{temp},{nivel},{puerta}"
    return f"${body}*{compute_frame_checksum(body)}\n"


class FakeSerial:
    def __init__(self, lines: list[bytes], **kwargs) -> None:
        self._lines = list(lines)
        self.kwargs = kwargs
        self.is_open = True
        self.buffer_reset_count = 0

    def reset_input_buffer(self) -> None:
        self.buffer_reset_count += 1

    def readline(self) -> bytes:
        return self._lines.pop(0) if self._lines else b""

    def close(self) -> None:
        self.is_open = False


def test_parseo_correcto_de_trama_serial():
    frame = _make_frame("21.5", "80.0", "false")
    lectura = parse_serial_frame(frame)
    assert lectura is not None
    assert lectura.as_payload() == {
        "ac_temp_c": 21.5,
        "wc_nivel_pct": 80.0,
        "wc_puerta_abierta": False,
    }

    frame_open = _make_frame("-40.0", "100.0", "true")
    lectura_open = parse_serial_frame(frame_open)
    assert lectura_open is not None
    assert lectura_open.as_payload() == {
        "ac_temp_c": -40.0,
        "wc_nivel_pct": 100.0,
        "wc_puerta_abierta": True,
    }


def test_rechazo_de_checksum_invalido_y_tramas_corruptas():
    valid = _make_frame("22.0", "55.5", "false")
    bad_cs = valid[:-3] + "00\n"
    if bad_cs == valid:
        bad_cs = valid[:-3] + "FF\n"

    assert parse_serial_frame(bad_cs) is None
    assert parse_serial_frame("VOLVO,22.0,55.5,false*1A\n") is None  # sin '$'
    assert parse_serial_frame("$VOLVO,22.0,55.5,false\n") is None  # sin '*'
    assert parse_serial_frame("$VOLVO,22.0,55.5,false*ZZ\n") is None  # hex inválido
    assert parse_serial_frame(_make_frame("22.0", "55.5", "false", tag="OTRO")) is None
    assert parse_serial_frame("$VOLVO,22.0,55.5*00\n") is None  # faltan campos


@pytest.mark.parametrize(
    ("temp", "nivel", "puerta"),
    [
        ("-40.1", "50.0", "false"),  # temp bajo mínimo
        ("85.1", "50.0", "false"),   # temp sobre máximo
        ("-127.0", "50.0", "false"), # DS18B20 desconectado
        ("22.0", "-0.1", "false"),   # nivel negativo
        ("22.0", "100.1", "false"),  # nivel > 100
        ("nan", "50.0", "false"),    # NaN
        ("inf", "50.0", "false"),    # Inf
        ("22.0", "50.0", "maybe"),   # booleano inválido
    ],
)
def test_validacion_de_rangos_y_tipos(temp: str, nivel: str, puerta: str):
    assert parse_serial_frame(_make_frame(temp, nivel, puerta)) is None


def test_parseo_respeta_edge_sensores_sin_valores_null():
    frame = _make_frame("23.4", "42.0", "true")
    lectura = parse_serial_frame(frame, habilitados=("ac_temp_c", "wc_puerta_abierta"))
    assert lectura is not None
    payload = lectura.as_payload()
    assert payload == {"ac_temp_c": 23.4, "wc_puerta_abierta": True}
    assert all(v is not None for v in payload.values())


def test_mcu_bridge_descarta_corruptas_y_lee_siguiente_valida():
    good = _make_frame("24.1", "67.5", "false").encode("ascii")
    lines = [
        b"basura sin formato\n",
        b"$VOLVO,24.1,67.5,false*00\n",  # checksum inválido
        _make_frame("99.9", "50.0", "false").encode("ascii"),  # fuera de rango
        good,
    ]
    fake_ref: list[FakeSerial] = []

    def factory(**kwargs):
        conn = FakeSerial(lines, **kwargs)
        fake_ref.append(conn)
        return conn

    bridge = McuBridgeSensors(
        port="/dev/ttyHS1",
        baudrate=115200,
        habilitados=PROTOTIPO,
        serial_factory=factory,
    )
    lectura = bridge.read()
    assert lectura.as_payload() == {
        "ac_temp_c": 24.1,
        "wc_nivel_pct": 67.5,
        "wc_puerta_abierta": False,
    }
    assert fake_ref[0].kwargs["port"] == "/dev/ttyHS1"
    assert fake_ref[0].kwargs["baudrate"] == 115200
    assert fake_ref[0].buffer_reset_count == 1
    bridge.close()


def test_mcu_bridge_falla_si_no_hay_tramas_validas():
    bridge = McuBridgeSensors(
        port="/dev/ttyHS1",
        baudrate=115200,
        max_attempts=3,
        serial_factory=lambda **kw: FakeSerial([b"", b"corrupta\n", b"$VOLVO,999,0,false*00\n"], **kw),
    )
    with pytest.raises(RuntimeError, match="No se recibió una trama serial válida"):
        bridge.read()


def test_compatibilidad_con_esquema_json_del_contrato():
    frame = _make_frame("21.5", "80.0", "false")
    lectura = parse_serial_frame(frame)
    assert lectura is not None

    key = bytes.fromhex("0123456789abcdef" * 4)
    msg = build_message("VOLVO-9800-01", 1, lectura.as_payload(), key)

    # Verifica campos obligatorios y ausencia de adicionales (additionalProperties: false)
    assert set(msg.keys()) == set(SCHEMA["required"])
    assert re.fullmatch(SCHEMA["properties"]["bus_id"]["pattern"], msg["bus_id"])
    assert isinstance(msg["seq"], int) and msg["seq"] >= SCHEMA["properties"]["seq"]["minimum"]
    assert re.fullmatch(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$", msg["timestamp"])
    assert re.fullmatch(SCHEMA["properties"]["nonce"]["pattern"], msg["nonce"])
    assert re.fullmatch(SCHEMA["properties"]["signature"]["pattern"], msg["signature"])
    assert verify_signature(msg, key)

    sensor_props = SCHEMA["properties"]["sensores"]["properties"]
    assert len(msg["sensores"]) >= SCHEMA["properties"]["sensores"]["minProperties"]
    for name, value in msg["sensores"].items():
        assert name in sensor_props
        assert value is not None
        spec = sensor_props[name]
        if spec["type"] == "number":
            assert isinstance(value, (int, float)) and not isinstance(value, bool)
            assert spec["minimum"] <= value <= spec["maximum"]
        elif spec["type"] == "boolean":
            assert isinstance(value, bool)


def test_selector_de_fuente_de_sensores():
    assert isinstance(create_sensor_source("simulated"), SimulatedSensors)
    assert isinstance(create_sensor_source("mcu"), McuBridgeSensors)
    with pytest.raises(ValueError, match="EDGE_SENSOR_SOURCE inválido"):
        create_sensor_source("desconocido")


def test_seq_store_persiste_entre_reinicios(tmp_path: Path):
    seq_file = tmp_path / "seq"
    store1 = SeqStore(seq_file)
    assert store1.next() == 1
    assert store1.next() == 2

    store2 = SeqStore(seq_file)
    assert store2.next() == 3
