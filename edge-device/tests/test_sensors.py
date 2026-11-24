import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from volvo_edge.sensors import (  # noqa: E402
    CATALOGO,
    PROTOTIPO,
    Lectura,
    SimulatedSensors,
    sensores_habilitados,
)

SCHEMA = json.loads((ROOT.parent / "shared/contracts/telemetry.schema.json").read_text())


def test_catalogo_coincide_con_el_contrato():
    assert set(CATALOGO) == set(SCHEMA["properties"]["sensores"]["properties"])


def test_por_defecto_solo_los_tres_del_prototipo():
    assert sensores_habilitados("") == PROTOTIPO == ("ac_temp_c", "wc_nivel_pct", "wc_puerta_abierta")


def test_lista_configurada_y_sin_duplicados():
    assert sensores_habilitados(" ac_temp_c, cabina_co2_ppm ,ac_temp_c") == ("ac_temp_c", "cabina_co2_ppm")


def test_sensor_desconocido_falla_al_arrancar():
    with pytest.raises(ValueError, match="fuera del catálogo"):
        sensores_habilitados("ac_temp_c,gps")


def test_simulador_envia_solo_los_habilitados():
    payload = SimulatedSensors(PROTOTIPO).read().as_payload()
    assert set(payload) == set(PROTOTIPO)


def test_lectura_omite_los_no_instalados_y_no_puede_ir_vacia():
    lectura = Lectura(ac_temp_c=21.0, wc_puerta_abierta=False)
    assert lectura.as_payload() == {"ac_temp_c": 21.0, "wc_puerta_abierta": False}
    with pytest.raises(ValueError):
        Lectura().as_payload()
