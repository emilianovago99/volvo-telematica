"""Vida útil de sensores (Posventa): semáforo, ritmo, avisos al cruzar umbrales y quién registra cambios."""

import json
import time
from datetime import UTC, datetime
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app import vida_util as vu
from app.config import Settings
from app.main import app
from app.security.auth import AuthService, Empresa, Principal, Session

AHORA = datetime(2026, 11, 25, 12, 0, tzinfo=UTC)
ORIGIN = {"origin": "https://localhost"}
TEC = Empresa("tec-laguna", "Tec Laguna", ("VOLVO-9800-01", "VOLVO-9800-02"))
OMNI = Empresa("omnibus", "Omnibus", ("VOLVO-9800-03",))


def fila(
    sensor="wc_puerta_abierta", uso_inicial=0, medido=0, ventana=0, dias=7.0, avisos=None, bus="VOLVO-9800-01"
):
    cat = vu.CATALOGO[sensor]
    return {
        "id": 1, "bus_id": bus, "sensor": sensor, "modelo": cat.modelo, "unidad": cat.unidad,
        "vida_nominal": cat.vida_nominal, "uso_inicial": uso_inicial, "uso_medido": medido,
        "uso_ventana": ventana, "dias_ventana": dias, "instalado_en": AHORA, "avisos": avisos,
        "ultimo_seq": 4321,
    }


@pytest.mark.parametrize(("pct", "estado"), [(0, "verde"), (79.9, "verde"), (80, "ambar"), (89.9, "ambar"),
                                             (90, "rojo"), (130, "rojo")])
def test_semaforo_del_equipo(pct, estado):
    assert vu.estado_de(pct) == estado


def test_ejemplo_del_mentor_quedan_dos_meses():
    # 10 000 ciclos nominales del ejemplo, escalado a los 300 000 del HW-201: 90 % usado, 500 ciclos/día.
    c = vu.calcular(fila(uso_inicial=270_000, ventana=3_500, dias=7), AHORA)
    assert c["pct"] == 90.0 and c["estado"] == "rojo"
    assert c["ritmo_dia"] == 500.0
    assert c["dias_restantes"] == 60.0
    assert c["fecha_estimada"] == "2027-01-24"


def test_sin_datos_recientes_no_inventa_fecha():
    c = vu.calcular(fila(uso_inicial=100_000, dias=None), AHORA)
    assert c["ritmo_dia"] is None and c["dias_restantes"] is None and c["fecha_estimada"] is None


def test_agotado_marca_cero_dias():
    c = vu.calcular(fila(uso_inicial=310_000, ventana=0, dias=7), AHORA)
    assert c["pct"] == 103.3 and c["dias_restantes"] == 0.0


def test_uso_medido_se_suma_al_previo():
    c = vu.calcular(fila(sensor="ac_temp_c", uso_inicial=20_000, medido=12.5), AHORA)
    assert c["uso"] == 20_012.5 and c["unidad"] == "horas" and c["modelo"] == "DS18B20"


def test_aviso_ambar_una_sola_vez():
    c = vu.calcular(fila(uso_inicial=246_000), AHORA)  # 82 %
    [a] = vu.alertas_pendientes(c, 4321, AHORA)
    assert (a.tipo, a.severidad, a.seq) == ("vida_util_ambar_wc_puerta_abierta", "advertencia", 4321)
    assert "HW-201" in a.mensaje and "82 %" in a.mensaje
    ya = vu.calcular(fila(uso_inicial=246_000, avisos=[a.tipo]), AHORA)
    assert vu.alertas_pendientes(ya, 4321, AHORA) == []


def test_en_rojo_avisa_critico_aunque_ya_hubo_ambar():
    c = vu.calcular(fila(uso_inicial=280_000, avisos=["vida_util_ambar_wc_puerta_abierta"]), AHORA)
    [a] = vu.alertas_pendientes(c, 1, AHORA)
    assert (a.tipo, a.severidad) == ("vida_util_rojo_wc_puerta_abierta", "critica")


def test_verde_no_avisa():
    assert vu.alertas_pendientes(vu.calcular(fila(uso_inicial=10), AHORA), 1, AHORA) == []


async def test_revisar_emite_difunde_y_notifica(monkeypatch):
    from app.db import repository

    filas = [fila(uso_inicial=246_000), fila(sensor="ac_temp_c", uso_inicial=100)]
    guardadas = []

    async def vida_util(db, buses):
        return filas

    async def insert_alert(db, alerta):
        guardadas.append(alerta)

    monkeypatch.setattr(repository, "vida_util", vida_util)
    monkeypatch.setattr(repository, "insert_alert", insert_alert)
    ws = SimpleNamespace(sent=[])

    async def broadcast(env):
        ws.sent.append(env)

    ws.broadcast = broadcast
    notificadas = []
    emitidas = await vu.revisar(object(), ws, notificadas.append)
    assert [a.tipo for a in emitidas] == ["vida_util_ambar_wc_puerta_abierta"]
    assert guardadas == emitidas == notificadas
    assert ws.sent[0].type == "alert"


def test_etiquetas_push_sin_valores():
    from app.notifications.policy import ETIQUETAS

    for sensor in vu.CATALOGO:
        for nivel in ("ambar", "rojo"):
            etiqueta = ETIQUETAS[vu.tipo_alerta(nivel, sensor)]
            assert "%" not in etiqueta  # la notificación push no lleva valores


# ---------------------------------------------------------------- API


@pytest.fixture
def client(tmp_path, monkeypatch):
    from app.db import repository

    path = tmp_path / "assignments.json"
    path.write_text(json.dumps({
        "empresas": {
            "tec-laguna": {"nombre": "Tec Laguna", "buses": list(TEC.buses)},
            "omnibus": {"nombre": "Omnibus", "buses": list(OMNI.buses)},
        },
        "usuarios": {},
    }), encoding="utf-8")
    auth = AuthService(Settings(assignments_file=path))
    for token, role, empresas in [
        ("tec", "tecnico", (TEC, OMNI)),
        ("resp", "responsable", (TEC,)),
        ("chofer", "chofer", (Empresa(TEC.id, TEC.nombre, ("VOLVO-9800-01",)),)),
    ]:
        buses = frozenset(b for e in empresas for b in e.buses)
        auth.sessions[token] = Session(Principal(token, token, role, buses, empresas), time.time() + 60)
    app.state.auth = auth
    app.state.ws = SimpleNamespace()
    llamadas: dict = {"buses": None, "reemplazos": []}

    async def vida_util(db, buses):
        llamadas["buses"] = buses
        return [fila(bus=b) for b in buses]

    async def reemplazar(db, bus_id, sensor, modelo, unidad, nominal, usuario, auditoria):
        llamadas["reemplazos"].append((bus_id, sensor, modelo, usuario))
        return 99

    async def sin_fila(*_a, **_k):
        return None

    async def nada(*_a, **_k):
        return []

    async def audit_insert(target, event):
        pass

    monkeypatch.setattr(repository, "vida_util", vida_util)
    monkeypatch.setattr(repository, "reemplazar_componente", reemplazar)
    monkeypatch.setattr(repository, "permisos_vista", nada)
    monkeypatch.setattr(repository, "permisos_cuenta", sin_fila)
    monkeypatch.setattr("app.api.audit_middleware.insert_audit", audit_insert)
    app.state.db = SimpleNamespace(writer=object())
    c = TestClient(app, base_url="https://localhost")
    c.llamadas = llamadas
    yield c
    app.state.db = None


def como(c, token):
    c.cookies.set("volvo_session", token)
    return c


def test_responsable_ve_solo_sus_unidades(client):
    r = como(client, "resp").get("/api/vida-util")
    assert r.status_code == 200
    assert client.llamadas["buses"] == ["VOLVO-9800-01", "VOLVO-9800-02"]
    assert r.json()[0]["estado"] == "verde" and r.json()[0]["nombre"] == "Puerta del sanitario"


def test_unidad_ajena_es_404(client):
    assert como(client, "resp").get("/api/vida-util?bus_id=VOLVO-9800-03").status_code == 404


def test_chofer_sin_permiso_de_vida_util(client):
    assert como(client, "chofer").get("/api/vida-util").status_code == 403


def test_responsable_registra_cambio(client):
    r = como(client, "resp").post("/api/vida-util/VOLVO-9800-01/wc_puerta_abierta/reemplazo", headers=ORIGIN)
    assert r.status_code == 201
    assert client.llamadas["reemplazos"] == [("VOLVO-9800-01", "wc_puerta_abierta", "HW-201", "resp")]


@pytest.mark.parametrize(
    ("token", "url", "headers", "codigo"),
    [
        ("chofer", "/api/vida-util/VOLVO-9800-01/wc_puerta_abierta/reemplazo", ORIGIN, 403),
        ("resp", "/api/vida-util/VOLVO-9800-03/wc_puerta_abierta/reemplazo", ORIGIN, 404),
        ("resp", "/api/vida-util/VOLVO-9800-01/cabina_co2_ppm/reemplazo", ORIGIN, 404),
        ("resp", "/api/vida-util/VOLVO-9800-01/wc_puerta_abierta/reemplazo", {"origin": "https://evil"}, 403),
    ],
)
def test_reemplazo_rechazado(client, token, url, headers, codigo):
    assert como(client, token).post(url, headers=headers).status_code == codigo
    assert client.llamadas["reemplazos"] == []


# ---------------------------------------------------------------- Ingeniería (misma app de prueba)


def test_ingenieria_solo_tecnico(client, monkeypatch):
    from app.db import repository

    async def lecturas(db, buses, desde):
        return {b: [] for b in buses}

    async def alertas(db, buses, desde, limite):
        return []

    monkeypatch.setattr(repository, "lecturas_ingenieria", lecturas)
    monkeypatch.setattr(repository, "recent_alerts", alertas)
    assert como(client, "resp").get("/api/ingenieria").status_code == 403
    assert como(client, "chofer").get("/api/ingenieria").status_code == 403
    r = como(client, "tec").get("/api/ingenieria?horas=168")
    assert r.status_code == 200 and r.json()["tanque_l"] == 200 and len(r.json()["unidades"]) == 3
    assert como(client, "tec").get("/api/ingenieria?horas=5").status_code == 422
