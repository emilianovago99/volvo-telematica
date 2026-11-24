import json
import time
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.config import Settings
from app.db import audit, repository
from app.main import app
from app.security.auth import AuthService, Principal, Session
from app.ws.manager import ConnectionManager


@pytest.fixture
def audit_client(tmp_path, monkeypatch):
    path = tmp_path / "assignments.json"
    path.write_text(json.dumps({"empresas": {}, "usuarios": {}}), encoding="utf-8")
    auth = AuthService(Settings(assignments_file=path))
    for role in ("tecnico", "responsable", "chofer"):
        auth.sessions[role] = Session(Principal(role, role, role, frozenset()), time.time() + 60)
    app.state.auth = auth
    app.state.db = SimpleNamespace(writer=object())
    events = []

    async def insert(target, event):
        events.append(event)

    monkeypatch.setattr("app.api.audit_middleware.insert_audit", insert)
    monkeypatch.setattr("app.api.auth.insert_audit", insert)
    client = TestClient(app, base_url="https://localhost")
    yield client, events
    app.state.db = None


def test_consulta_y_rechazo_se_registran(audit_client, monkeypatch):
    client, events = audit_client

    async def rows(*args):
        return [{"id": 5}, {"id": 4}]

    monkeypatch.setattr(audit, "list_audit", rows)
    client.cookies.set("volvo_session", "chofer")
    assert client.get("/api/auditoria").status_code == 403
    assert events[-1].principal.subject == "chofer"
    assert events[-1].estado == 403
    client.cookies.set("volvo_session", "tecnico")
    response = client.get("/api/auditoria?limite=1")
    assert response.status_code == 200
    assert response.json() == {"eventos": [{"id": 5}], "siguiente": 5}
    assert events[-1].principal.subject == "tecnico"
    assert events[-1].accion == "GET"
    assert events[-1].recurso == "/api/auditoria"
    assert events[-1].detalle == {"parametros": {"limite": "1"}}


def test_sin_auditoria_no_se_entrega_consulta_ni_se_cierra_sesion(audit_client, monkeypatch):
    client, _ = audit_client
    client.cookies.set("volvo_session", "tecnico")

    async def unavailable(*args):
        raise OSError("database unavailable")

    monkeypatch.setattr("app.api.audit_middleware.insert_audit", unavailable)
    monkeypatch.setattr("app.api.auth.insert_audit", unavailable)
    assert client.get("/api/health").status_code == 200
    assert client.get("/api/auth/me").status_code == 503
    assert client.post("/api/auth/logout", headers={"origin": "https://localhost"}).status_code == 503
    assert app.state.auth.session("tecnico") is not None


def test_parametros_sensibles_no_se_guardan(audit_client):
    client, events = audit_client
    response = client.get("/api/auth/me?token=secreto&horas=24")
    assert response.status_code == 401
    assert events[-1].detalle == {"parametros": {"horas": "24"}}
    assert events[-1].principal is None


def test_sesion_nueva_se_revoca_si_falla_auditoria(audit_client, monkeypatch):
    client, _ = audit_client

    async def finish_login(state, code):
        app.state.auth.sessions["nueva"] = Session(
            Principal("sujeto", "usuario", "tecnico", frozenset()), time.time() + 60,
        )
        return "nueva"

    async def unavailable(*args):
        raise OSError("database unavailable")

    monkeypatch.setattr(app.state.auth, "finish_login", finish_login)
    monkeypatch.setattr("app.api.audit_middleware.insert_audit", unavailable)
    client.cookies.set("volvo_login_state", "state")
    response = client.get("/api/auth/callback?state=state&code=secret", follow_redirects=False)
    assert response.status_code == 503
    assert app.state.auth.session("nueva") is None
    assert "volvo_session" not in response.cookies


def test_websocket_se_audita_antes_de_conceder_acceso(audit_client, monkeypatch):
    client, events = audit_client
    app.state.ws = ConnectionManager(app.state.auth)

    async def insert(target, event):
        events.append(event)

    monkeypatch.setattr("app.main.insert_audit", insert)
    client.cookies.set("volvo_session", "tecnico")
    with client.websocket_connect("/ws/live", headers={"origin": "https://localhost"}):
        assert events[-1].accion == "CONNECT"
        assert events[-1].principal.subject == "tecnico"
        assert events[-1].estado == 200
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("/ws/live", headers={"origin": "https://evil.example"}):
            pass
    assert events[-1].estado == 403


@pytest.mark.parametrize("role", ["responsable", "chofer"])
def test_solo_tecnicos_consultan_auditoria(audit_client, role):
    client, _ = audit_client
    client.cookies.set("volvo_session", role)
    assert client.get("/api/auditoria").status_code == 403


async def test_cambio_e_historial_se_revierten_si_falla_auditoria(monkeypatch):
    class Transaction:
        rolled_back = False

        async def __aenter__(self):
            return self

        async def __aexit__(self, kind, value, tb):
            self.rolled_back = kind is not None

    transaction = Transaction()

    class Connection:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            pass

        def transaction(self):
            return transaction

        async def fetchrow(self, sql, *args):
            if "FOR UPDATE" in sql:
                return {"nombre": "Anterior", "abrev": None, "color": None}
            return {"id": "empresa", "nombre": "Nuevo", "abrev": None, "color": None}

        async def execute(self, sql, *args):
            pass

    class Writer:
        def acquire(self):
            return Connection()

    async def fail(*args):
        raise OSError("audit unavailable")

    monkeypatch.setattr(repository, "insert_audit", fail)
    event = audit.AuditEvent("PATCH", "/api/empresas/empresa", None)
    with pytest.raises(OSError):
        await repository.actualizar_empresa_perfil(
            SimpleNamespace(writer=Writer()), "empresa", {"nombre": "Nuevo"}, "usuario", "sujeto", event,
        )
    assert transaction.rolled_back
    assert event.detalle["antes"]["nombre"] == "Anterior"
    assert event.detalle["despues"]["nombre"] == "Nuevo"
