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


def test_tanque_demo_6_cm_arriba():
    # Escala del equipo: 100 − 1.93 × cm. Vacío a 11 cm (78.8), lleno a 6 cm (88.4); cada cm de agua = 20 %.
    cal = calibracion.leer("VOLVO-9800-01=78.8:88.4")
    pct = lambda cm: calibracion.aplicar(  # noqa: E731
        _msg(wc_nivel_pct=round(100 - 21.2 / 11 * cm, 1), ac_temp_c=21), cal).sensores.wc_nivel_pct
    assert pct(11) == 0 and pct(6) == 100 and pct(0) == 100
    assert 48 <= pct(8.5) <= 52  # 2.5 de 5 cm de agua: medio tanque


def test_equipo_manda_distancia_en_cm():
    # El equipo ahora manda la distancia del ultrasónico en cm (tope 20 sin eco). Vacío = 11 cm, lleno = 6 cm.
    cal = calibracion.leer("VOLVO-9800-01=11:6")
    pct = lambda cm: calibracion.aplicar(_msg(wc_nivel_pct=cm, ac_temp_c=20), cal).sensores.wc_nivel_pct  # noqa: E731
    assert pct(11) == 0 and pct(6) == 100 and pct(8.5) == 50
    assert pct(10) == 20 and pct(9.7) == 26
    assert pct(20) == 0     # nada enfrente (tope del equipo): vacío, no se descarta
    assert pct(5) == 100    # mano encima / agua por arriba del borde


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
