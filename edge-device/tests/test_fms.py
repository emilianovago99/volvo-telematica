"""Decodificador J1939 del FMS Gateway, estado vigente, simulador y candado de solo escucha."""

import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from volvo_edge import fms  # noqa: E402
from volvo_edge.publisher import build_message  # noqa: E402
from volvo_edge.signing import compute_signature  # noqa: E402

SCHEMA = json.loads((ROOT.parent / "shared/contracts/telemetry.schema.json").read_text())
VECTOR = json.loads((ROOT.parent / "shared/contracts/test-vectors/telemetry_valid_fms.json").read_text())


@pytest.mark.parametrize(
    ("can_id", "data", "esperado"),
    [
        # Las mismas tramas que la página explicativa de CAN.
        (0x18FEF100, "0000320000000000", {"velocidad_kmh": 50.0}),
        (0x18FEE500, "80C40300FFFFFFFF", {"motor_horas": pytest.approx(12345.6)}),
        (0x18FEF500, "FFFFFF4025FFFFFF", {"temp_exterior_c": 25.0}),
        (0x18FE4E21, "F0FFFFFFFFFFFFFF", {"puertas_abiertas": True}),
        (0x18FE4E21, "F2FFFFFFFFFFFFFF", {"puertas_abiertas": False}),
        (0x0CF00400, "FFFFFF002EFFFFFF", {"motor_rpm": 1472.0}),
    ],
)
def test_decodifica_tramas_conocidas(can_id, data, esperado):
    assert fms.decodificar(can_id, bytes.fromhex(data)) == esperado


def test_no_disponible_y_ajenas_se_ignoran():
    assert fms.decodificar(0x18FEF100, bytes.fromhex("FFFFFFFFFFFFFFFF")) == {}  # velocidad "no disponible"
    assert fms.decodificar(0x18FE4E21, bytes.fromhex("FFFFFFFFFFFFFFFF")) == {}
    assert fms.decodificar(0x18FEF100, b"\x00\x00") == {}                        # trama corta
    assert fms.decodificar(0x18FECA00, bytes(8)) == {}                            # PGN que no leemos


def test_pgn_pdu1_excluye_el_destino():
    assert fms.pgn_de(0x18FEF100) == fms.PGN_CCVS
    assert fms.pgn_de(0x18EA21F9) == 0xEA00  # PDU1 (PF < 240): 0x21 es destino


@pytest.mark.parametrize(
    ("codificar", "valor", "campo"),
    [
        (fms.codificar_velocidad, 63.5, "velocidad_kmh"),
        (fms.codificar_rpm, 1500.0, "motor_rpm"),
        (fms.codificar_odometro, 184_250.5, "odometro_km"),
        (fms.codificar_horas, 12_345.6, "motor_horas"),
        (fms.codificar_temp_exterior, -5.25, "temp_exterior_c"),
    ],
)
def test_codificar_y_decodificar_ida_y_vuelta(codificar, valor, campo):
    assert fms.decodificar(*codificar(valor))[campo] == pytest.approx(valor, abs=0.01)


def test_estado_omite_datos_viejos_y_fuera_de_rango():
    reloj = [100.0]
    estado = fms.EstadoFms(vigencia_s=10, reloj=lambda: reloj[0])
    assert estado.bloque() is None
    fms.alimentar(estado, [fms.codificar_velocidad(50.004), fms.codificar_temp_exterior(150)])
    assert estado.bloque() == {"velocidad_kmh": 50.0}  # 150 °C no se envía: tumbaría el mensaje completo
    reloj[0] += 11
    assert estado.bloque() is None


def test_campos_coinciden_con_el_contrato():
    contrato = SCHEMA["properties"]["vehiculo"]["properties"]
    assert set(fms.RANGOS) | {"puertas_abiertas"} == set(contrato)
    for campo, (lo, hi) in fms.RANGOS.items():
        assert (contrato[campo]["minimum"], contrato[campo]["maximum"]) == (lo, hi)


def test_simulador_es_coherente():
    sim = fms.FmsSimulado()
    estado = fms.EstadoFms()
    for t in range(0, 121):
        fms.alimentar(estado, sim.tramas(float(t)))
        b = estado.bloque()
        if b["puertas_abiertas"]:
            assert b["velocidad_kmh"] == 0  # nunca abre puertas en movimiento
    assert b["odometro_km"] > 184_250  # avanzó durante el recorrido
    fms.alimentar(estado, sim.tramas(60.0 + 120))
    assert estado.bloque()["velocidad_kmh"] > 50


def test_mensaje_firmado_incluye_vehiculo_y_lo_omite_sin_datos():
    key = bytes.fromhex(VECTOR["key_hex"])
    con = build_message("VOLVO-9800-01", 7, {"ac_temp_c": 22.0}, key, {"velocidad_kmh": 50.0})
    assert con["vehiculo"] == {"velocidad_kmh": 50.0}
    assert con["signature"] == compute_signature(con, key)
    assert "vehiculo" not in build_message("VOLVO-9800-01", 8, {"ac_temp_c": 22.0}, key, None)


def test_vector_compartido_con_fms():
    msg = {k: v for k, v in VECTOR["message"].items() if k != "signature"}
    assert compute_signature(msg, bytes.fromhex(VECTOR["key_hex"])) == VECTOR["message"]["signature"]


# ---------------------------------------------------------------- Solo escucha

IP_NORMAL = "3: can0: <NOARP,UP,LOWER_UP,ECHO> mtu 16\n    link/can\n    can state ERROR-ACTIVE"
IP_LISTEN = "3: can0: <NOARP,UP,LOWER_UP,ECHO> mtu 16\n    link/can\n    can <LISTEN-ONLY> state ERROR-ACTIVE"
IP_VCAN = "4: vcan0: <NOARP,UP,LOWER_UP> mtu 72\n    link/can  promiscuity 0\n    vcan numtxqueues 1"


@pytest.mark.parametrize(("salida", "ok"), [(IP_NORMAL, False), (IP_LISTEN, True), (IP_VCAN, True)])
def test_verificar_solo_escucha(salida, ok):
    assert fms.verificar_solo_escucha("can0", ejecutar=lambda _cmd: salida) is ok


def test_lector_se_niega_sin_listen_only(monkeypatch):
    monkeypatch.setattr(fms, "verificar_solo_escucha", lambda _canal: False)
    with pytest.raises(RuntimeError, match="listen-only"):
        fms.LectorCan("can0", fms.EstadoFms()).iniciar()


def test_lector_no_tiene_metodo_de_envio():
    publicos = {n for n in dir(fms.LectorCan) if not n.startswith("_")}
    assert publicos == {"iniciar"}
