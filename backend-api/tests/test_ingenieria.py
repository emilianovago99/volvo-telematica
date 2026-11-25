"""Vista Ingeniería: uso (aperturas, agua) y fallas de sensores (qué, cómo, cada cuánto, por qué)."""

from datetime import UTC, datetime, timedelta

from app import ingenieria as ing

T0 = datetime(2026, 11, 25, 0, 0, tzinfo=UTC)


def serie(**columnas):
    """Filas cada 5 s a partir de listas por columna (None = el sensor no vino en ese mensaje)."""
    n = max(len(v) for v in columnas.values())
    filas = []
    for i in range(n):
        f = {"seq": i + 1, "ts_recepcion": T0 + timedelta(seconds=5 * i),
             "ac_temp_c": None, "wc_nivel_pct": None, "wc_puerta_abierta": None}
        for k, v in columnas.items():
            f[k] = v[i] if i < len(v) else v[-1]
        filas.append(f)
    return filas


def fallas(filas):
    return [(e.sensor, e.tipo) for e in ing.analizar_unidad("B", filas, T0, 3600)[1]]


def test_aperturas_y_agua_escalada_al_tanque():
    filas = serie(
        wc_puerta_abierta=[False, True, True, False, True, False],
        wc_nivel_pct=[80.0, 79.0, 78.0, 78.1, 77.0, 76.0],
    )
    r = ing.analizar({"B": filas}, [], T0, T0 + timedelta(hours=1), 3600, tanque_l=200)
    u = r["unidades"][0]
    assert u["aperturas"] == 2
    assert u["agua_l"] == 8.2  # bajó 4.1 % de un tanque de 200 L; la subida de 0.1 es ruido
    assert r["serie"][0]["aperturas"] == 2


def test_recarga_no_cuenta_como_consumo():
    filas = serie(wc_nivel_pct=[20.0, 19.0, 60.0, 95.0, 94.0])
    uso, _ = ing.analizar_unidad("B", filas, T0, 3600)
    assert uso.recargas == 2 and round(uso.agua_pct, 1) == 2.0


def test_eco_falso_detenido_es_falla_y_no_consumo():
    filas = serie(wc_nivel_pct=[60.0, 60.0, 25.0, 60.0, 59.5])
    uso, eps = ing.analizar_unidad("B", filas, T0, 3600)
    assert [(e.sensor, e.tipo) for e in eps] == [("wc_nivel_pct", "pico")]
    assert round(uso.agua_pct, 1) == 0.5


def test_oleaje_en_movimiento_no_es_falla():
    filas = serie(wc_nivel_pct=[60.0, 60.0, 25.0, 60.0], veh_velocidad_kmh=[50.0])
    uso, eps = ing.analizar_unidad("B", filas, T0, 3600)
    assert eps == [] and uso.agua_pct == 0


def test_ds18b20_reinicio_salto_y_ausencia():
    filas = serie(ac_temp_c=[22.0, 85.0, 22.1, 22.0, 34.0, 22.1, None, None, 22.0], wc_nivel_pct=[50.0])
    assert sorted(fallas(filas)) == [
        ("ac_temp_c", "reinicio"), ("ac_temp_c", "salto"), ("ac_temp_c", "sin_lectura"),
    ]  # el salto de ida y vuelta cuenta una sola vez


def test_causa_varios_sensores_a_la_vez():
    filas = serie(ac_temp_c=[22.0, None, 22.0], wc_nivel_pct=[50.0, None, 50.0])
    _, eps = ing.analizar_unidad("B", filas, T0, 3600)
    assert {e.causa for e in eps} == {
        "Fallan varios sensores a la vez: alimentación de los sensores o el STM32"
    }


def test_congelado_y_unidad_sin_datos():
    filas = serie(ac_temp_c=[22.0] * 400)  # 400 lecturas × 5 s = 33 min con el mismo valor
    filas.append({**filas[-1], "seq": 401, "ts_recepcion": filas[-1]["ts_recepcion"] + timedelta(minutes=2),
                  "ac_temp_c": 23.0})
    assert sorted(fallas(filas)) == [("ac_temp_c", "congelado"), ("unidad", "sin_datos")]


def test_resumen_cada_cuanto_y_funcion():
    filas = serie(ac_temp_c=[22.0, 85.0, 22.0, 85.0, 22.0])
    alertas = [{"bus_id": "B", "tipo": "ac_temp_alta"}] * 4 + [{"bus_id": "B", "tipo": "wc_nivel_bajo"}]
    r = ing.analizar({"B": filas}, alertas, T0, T0 + timedelta(hours=24), 3600, 200)
    [f] = r["fallas"]
    assert (f["veces"], f["cada_horas"], f["modelo"]) == (2, 12.0, "DS18B20")
    assert r["funcion"] == [{"bus_id": "B", "tipo": "ac_temp_alta", "como": "A/C por encima del rango",
                             "veces": 4, "cada_horas": 6.0}]


def test_vibracion_solo_si_ocurre_mas_en_movimiento():
    # La unidad se mueve la mitad del tiempo, pero los saltos ocurren siempre en movimiento.
    ac, vel = [], []
    for k in range(40):
        movimiento = k >= 20
        ac += [22.0, 34.0 if movimiento and k % 4 == 0 else 22.1]
        vel += [40.0 if movimiento else 0.0] * 2
    filas = serie(ac_temp_c=ac, veh_velocidad_kmh=vel)
    r = ing.analizar({"B": filas}, [], T0, T0 + timedelta(hours=1), 3600, 200)
    [f] = r["fallas"]
    assert f["tipo"] == "salto" and "posible vibración" in f["causa"]
