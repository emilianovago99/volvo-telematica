"""Ingesta MQTT → BD → WebSocket, alertas con estado y API REST (sin PostgreSQL real)."""

import json
import time
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import asyncpg
import pytest
from fastapi.testclient import TestClient

from app.alerts.rules import AlertEngine
from app.config import Settings
from app.contracts import TelemetryMessage
from app.db import repository
from app.main import app
from app.mqtt import consumer
from app.security.auth import AuthService, Principal, Session
from app.security.replay import ReplayGuard
from app.security.signing import compute_signature

BUS = "VOLVO-9800-01"
TOPIC = f"volvo/buses/{BUS}/telemetry"
KEY = bytes(range(32))
SETTINGS = SimpleNamespace(device_keys={BUS: KEY}, max_payload_bytes=4096)


def signed(seq: int, ts: datetime | None = None, **sensores) -> bytes:
    msg = {
        "bus_id": BUS, "seq": seq, "timestamp": (ts or datetime.now(UTC)).isoformat(),
        "nonce": f"{seq:016x}", "sensores": sensores or {"ac_temp_c": 21.5},
    }
    msg["signature"] = compute_signature(msg, KEY)
    return json.dumps(msg).encode()


def message(seq: int, ts: datetime, **sensores) -> TelemetryMessage:
    return TelemetryMessage.model_validate(json.loads(signed(seq, ts, **sensores)))


class FakeWS:
    def __init__(self):
        self.sent = []

    async def broadcast(self, env):
        self.sent.append(env)

    def types(self):
        return [e.type for e in self.sent]


class FakePool:
    def __init__(self, fail: Exception | None = None):
        self.calls = []
        self.fail = fail

    async def execute(self, sql, *args):
        if self.fail and "telemetria" in sql:
            raise self.fail
        self.calls.append((sql.split()[2], args))


def fake_db(fail: Exception | None = None):
    return SimpleNamespace(writer=FakePool(fail), reader=None)


def tables(db):
    return [t for t, _ in db.writer.calls]


# ---------------------------------------------------------------- Consumer


async def test_lectura_valida_se_persiste_antes_de_difundir():
    db, ws, guard = fake_db(), FakeWS(), ReplayGuard()
    await consumer.handle_message(TOPIC, signed(1), SETTINGS, guard, ws, db, AlertEngine())
    assert tables(db) == ["telematica.telemetria"]
    assert ws.types() == ["telemetry"]
    # El anti-replay avanzó: reenviar el mismo mensaje se rechaza y queda en la bitácora.
    await consumer.handle_message(TOPIC, signed(1), SETTINGS, guard, ws, db, AlertEngine())
    assert tables(db) == ["telematica.telemetria", "telematica.eventos_seguridad"]
    assert ws.sent[-1].data.tipo == "replay_seq"


async def test_firma_invalida_queda_en_bitacora():
    db, ws = fake_db(), FakeWS()
    raw = json.loads(signed(1))
    raw["signature"] = "0" * 64
    await consumer.handle_message(TOPIC, json.dumps(raw).encode(), SETTINGS, ReplayGuard(), ws, db)
    assert tables(db) == ["telematica.eventos_seguridad"]
    assert ws.sent[0].data.tipo == "firma_invalida"


@pytest.mark.parametrize(
    ("error", "codigo"),
    [(asyncpg.UniqueViolationError("dup"), "replay_seq"),
     (asyncpg.ForeignKeyViolationError("fk"), "bus_no_registrado")],
)
async def test_bd_rechaza_y_no_avanza_antireplay(error, codigo):
    db, ws, guard = fake_db(error), FakeWS(), ReplayGuard()
    await consumer.handle_message(TOPIC, signed(5), SETTINGS, guard, ws, db)
    assert ws.types() == ["security_event"]
    assert ws.sent[0].data.tipo == codigo
    assert tables(db) == ["telematica.eventos_seguridad"]
    guard.check(BUS, 5, datetime.now(UTC), f"{5:016x}")  # no lanza: el seq 5 no se marcó como visto


async def test_bd_caida_no_difunde_ni_avanza():
    db, ws, guard = fake_db(OSError("down")), FakeWS(), ReplayGuard()
    await consumer.handle_message(TOPIC, signed(1), SETTINGS, guard, ws, db)
    assert ws.sent == []
    guard.check(BUS, 1, datetime.now(UTC), f"{1:016x}")


async def test_alerta_se_persiste_y_difunde():
    db, ws = fake_db(), FakeWS()
    await consumer.handle_message(TOPIC, signed(1, cabina_co2_ppm=1500), SETTINGS, ReplayGuard(), ws, db,
                                  AlertEngine())
    assert ws.types() == ["telemetry", "alert"]
    assert tables(db) == ["telematica.telemetria", "telematica.alertas"]
    assert ws.sent[1].data.tipo == "cabina_co2_alto"


# ---------------------------------------------------------------- Alertas


T0 = datetime(2026, 11, 24, 12, 0, tzinfo=UTC)


def test_alerta_solo_al_entrar_en_la_condicion():
    eng = AlertEngine()
    assert [a.tipo for a in eng.evaluate(message(1, T0, ac_temp_c=30))] == ["ac_temp_alta"]
    assert eng.evaluate(message(2, T0, ac_temp_c=31)) == []  # sigue alta: no se repite
    assert eng.evaluate(message(3, T0, ac_temp_c=22)) == []  # se normaliza: se re-arma
    assert [a.tipo for a in eng.evaluate(message(4, T0, ac_temp_c=29))] == ["ac_temp_alta"]


def test_sensor_ausente_no_rearma():
    eng = AlertEngine()
    eng.evaluate(message(1, T0, extintor_presion_ok=False))
    assert eng.evaluate(message(2, T0, ac_temp_c=22)) == []
    assert eng.evaluate(message(3, T0, extintor_presion_ok=False)) == []


def test_alertas_de_seguridad_son_criticas():
    alerts = AlertEngine().evaluate(message(1, T0, extintor_presion_ok=False, salida_emergencia_abierta=True))
    assert {a.tipo: a.severidad for a in alerts} == {
        "extintor_sin_presion": "critica", "salida_emergencia_abierta": "critica",
    }
    assert all(a.valor is None for a in alerts)


def test_puerta_wc_alerta_por_duracion():
    eng = AlertEngine()
    assert eng.evaluate(message(1, T0, wc_puerta_abierta=True)) == []
    assert eng.evaluate(message(2, T0 + timedelta(seconds=600), wc_puerta_abierta=True)) == []
    [a] = eng.evaluate(message(3, T0 + timedelta(seconds=601), wc_puerta_abierta=True))
    assert a.tipo == "wc_puerta_abierta_prolongada" and a.valor == 601
    assert eng.evaluate(message(4, T0 + timedelta(seconds=900), wc_puerta_abierta=True)) == []
    eng.evaluate(message(5, T0 + timedelta(seconds=901), wc_puerta_abierta=False))
    assert eng.evaluate(message(6, T0 + timedelta(seconds=1600), wc_puerta_abierta=True)) == []


def test_lectura_normal_sin_alertas(vector):
    msg = TelemetryMessage.model_validate(vector["message"])
    assert AlertEngine().evaluate(msg) == []


# ---------------------------------------------------------------- API REST


@pytest.fixture
def client(monkeypatch, auth_app):
    async def audit_insert(target, event):
        pass

    async def list_buses(db, ids):
        return [{"bus_id": "VOLVO-9800-01", "modelo": "9800-4x2", "activo": True, "ultima": None}]

    async def history(db, bus_id, desde, hasta, limite):
        return [{"bus_id": bus_id, "desde": desde.isoformat(), "hasta": hasta.isoformat(), "limite": limite}]

    async def alerts(db, ids, desde, limite):
        return [{"bus_id": b} for b in ids]

    async def events(db, desde, limite):
        return [{"tipo": "firma_invalida"}]

    async def stats(db, desde):
        return {"aceptados": 10, "bloqueados": 1}

    async def summary(db, bus_id, desde, hasta, bucket_s):
        return [{"t": desde.isoformat(), "n": 3, "sensores": {}, "bucket": bucket_s}]

    monkeypatch.setattr(repository, "telemetry_summary", summary)
    monkeypatch.setattr(repository, "list_buses", list_buses)
    monkeypatch.setattr(repository, "telemetry_history", history)
    monkeypatch.setattr(repository, "recent_alerts", alerts)
    monkeypatch.setattr(repository, "recent_security_events", events)
    monkeypatch.setattr(repository, "security_stats", stats)
    monkeypatch.setattr("app.api.audit_middleware.insert_audit", audit_insert)
    app.state.db = SimpleNamespace(writer=object())
    yield TestClient(app, base_url="https://localhost")
    app.state.db = None


@pytest.fixture
def auth(tmp_path):
    path = tmp_path / "assignments.json"
    path.write_text(json.dumps({"empresas": {}, "usuarios": {}}), encoding="utf-8")
    return AuthService(Settings(assignments_file=path))


@pytest.fixture
def auth_app(auth):
    app.state.auth = auth
    for token, role, buses in [
        ("chofer", "chofer", {"VOLVO-9800-01"}),
        ("resp", "responsable", {"VOLVO-9800-01", "VOLVO-9800-02"}),
        ("tec", "tecnico", {"VOLVO-9800-01", "VOLVO-9800-02", "VOLVO-9800-03"}),
    ]:
        auth.sessions[token] = Session(Principal(token, token, role, frozenset(buses)), time.time() + 60)
    return auth


def get(client, token, url):
    client.cookies.set("volvo_session", token)
    return client.get(url)


def test_api_requiere_sesion(client):
    for url in ["/api/buses", f"/api/buses/{BUS}/telemetry", "/api/alerts", "/api/security-events"]:
        assert client.get(url).status_code == 401


def test_api_limita_al_alcance(client):
    r = get(client, "chofer", "/api/buses")
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    assert [b["bus_id"] for b in r.json()] == ["VOLVO-9800-01"]
    assert get(client, "chofer", "/api/buses/VOLVO-9800-02/telemetry").status_code == 404
    assert get(client, "chofer", "/api/alerts?bus_id=VOLVO-9800-02").status_code == 404
    scope = [a["bus_id"] for a in get(client, "resp", "/api/alerts").json()]
    assert scope == ["VOLVO-9800-01", "VOLVO-9800-02"]


def test_api_buses_incluye_asignadas_sin_registro(client):
    ids = {b["bus_id"]: b["modelo"] for b in get(client, "resp", "/api/buses").json()}
    assert ids == {"VOLVO-9800-01": "9800-4x2", "VOLVO-9800-02": None}


def test_api_rango_de_tendencias(client):
    [row] = get(client, "chofer", f"/api/buses/{BUS}/telemetry").json()
    assert row["limite"] == 500
    span = datetime.fromisoformat(row["hasta"]) - datetime.fromisoformat(row["desde"])
    assert span == timedelta(minutes=30)
    assert get(client, "chofer", f"/api/buses/{BUS}/telemetry?desde=2026-01-01T00:00:00Z"
                                 "&hasta=2026-01-03T00:00:00Z").status_code == 422
    assert get(client, "chofer", f"/api/buses/{BUS}/telemetry?limite=5000").status_code == 422


def test_bitacora_de_seguridad_solo_tecnico(client):
    assert get(client, "resp", "/api/security-events").status_code == 403
    body = get(client, "tec", "/api/security-events").json()
    assert body == {"aceptados": 10, "bloqueados": 1, "eventos": [{"tipo": "firma_invalida"}]}


def test_api_sin_bd_responde_503(auth_app):
    app.state.db = None
    c = TestClient(app, base_url="https://localhost")
    assert get(c, "tec", "/api/buses").status_code == 503


# ---------------------------------------------------------------- WebSocket


class Sock:
    def __init__(self):
        self.messages = []

    async def accept(self):
        pass

    async def send_text(self, text):
        self.messages.append(json.loads(text))


async def test_eventos_de_seguridad_solo_para_tecnicos(auth_app):
    from app.contracts import LiveEnvelope, SecurityEvent
    from app.ws.manager import ConnectionManager

    manager = ConnectionManager(auth_app)
    socks = {t: Sock() for t in ("chofer", "resp", "tec")}
    for token, sock in socks.items():
        await manager.connect(sock, token)
    await manager.broadcast(LiveEnvelope(type="security_event", data=SecurityEvent(
        tipo="firma_invalida", severidad="critica", bus_id="<script>", ocurrido_en=datetime.now(UTC),
    )))
    assert {t: len(s.messages) for t, s in socks.items()} == {"chofer": 0, "resp": 0, "tec": 1}


def test_histeresis_evita_alertas_repetidas_por_oscilacion():
    eng = AlertEngine()
    serie = [1210, 1190, 1205, 1150, 1290]  # oscila alrededor de 1200 sin bajar de 1100
    disparadas = [eng.evaluate(message(i, T0, cabina_co2_ppm=v)) for i, v in enumerate(serie, 1)]
    assert sum(len(d) for d in disparadas) == 1
    eng.evaluate(message(10, T0, cabina_co2_ppm=1100))  # normal con margen: se re-arma
    assert [a.tipo for a in eng.evaluate(message(11, T0, cabina_co2_ppm=1250))] == ["cabina_co2_alto"]


def test_resumen_historico(client):
    body = get(client, "chofer", f"/api/buses/{BUS}/resumen?horas=168").json()
    assert body["bucket_s"] == 3600 and body["puntos"][0]["bucket"] == 3600
    assert get(client, "chofer", f"/api/buses/{BUS}/resumen?horas=5").status_code == 422
    assert get(client, "chofer", "/api/buses/VOLVO-9800-02/resumen").status_code == 404
