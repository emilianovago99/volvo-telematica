"""Calibración del nivel de agua en el servidor (recipiente pequeño de la demo)."""

from datetime import UTC, datetime

from app import calibracion
from app.contracts import TelemetryMessage


def _msg(bus="VOLVO-9800-01", **sensores) -> TelemetryMessage:
    return TelemetryMessage(
        bus_id=bus, seq=1, timestamp=datetime.now(UTC), nonce="ab" * 8, signature="0" * 64,
        sensores=sensores,
    )


CAL = calibracion.leer("VOLVO-9800-01=78.8:100")


def test_leer():
    assert CAL == {"VOLVO-9800-01": (78.8, 100.0)}
    assert calibracion.leer("") == {}
    assert calibracion.leer("X=a:b, Y=50:50.5, Z=10:200") == {}  # inválidas se ignoran


def test_vacio_actual_es_cero_y_escala_lineal():
    assert calibracion.aplicar(_msg(wc_nivel_pct=78.8, ac_temp_c=21.8), CAL).sensores.wc_nivel_pct == 0
    assert calibracion.aplicar(_msg(wc_nivel_pct=89.4, ac_temp_c=21.8), CAL).sensores.wc_nivel_pct == 50
    assert calibracion.aplicar(_msg(wc_nivel_pct=100, ac_temp_c=21.8), CAL).sensores.wc_nivel_pct == 100
    assert calibracion.aplicar(_msg(wc_nivel_pct=75, ac_temp_c=21.8), CAL).sensores.wc_nivel_pct == 0  # ruido


def test_lectura_sin_eco_se_omite():
    m = calibracion.aplicar(_msg(wc_nivel_pct=0, ac_temp_c=21.8), CAL)
    assert m.sensores.wc_nivel_pct is None and m.sensores.ac_temp_c == 21.8


def test_otras_unidades_y_sensores_sin_cambio():
    m = _msg("VOLVO-9800-02", wc_nivel_pct=78.8, ac_temp_c=20)
    assert calibracion.aplicar(m, CAL) is m
    m = _msg(ac_temp_c=20)
    assert calibracion.aplicar(m, CAL) is m
