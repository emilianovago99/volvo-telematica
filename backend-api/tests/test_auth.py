import json
import time
from datetime import UTC, datetime
from types import SimpleNamespace
from urllib.parse import parse_qs, urlparse

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.config import Settings
from app.contracts import LiveEnvelope, SecurityEvent, Sensores, TelemetryEvent
from app.main import app
from app.security.auth import AuthService, LoginError, Principal, Session, load_assignments
from app.ws.manager import ConnectionManager

ASSIGNMENTS = {
    "empresas": {
        "omnibus": {"nombre": "Omnibus", "buses": ["VOLVO-9800-01", "VOLVO-9800-02"]},
        "norte": {"nombre": "Transportes del Norte", "buses": ["VOLVO-9800-03"]},
    },
    "usuarios": {
        "tec": {},
        "resp": {"empresa": "omnibus"},
        "chofer": {"empresa": "omnibus", "bus": "VOLVO-9800-01"},
    },
}
ALL = {"VOLVO-9800-01", "VOLVO-9800-02", "VOLVO-9800-03"}
OMNIBUS = {"VOLVO-9800-01", "VOLVO-9800-02"}
CHOFER = {"VOLVO-9800-01"}


def write_assignments(tmp_path, data):
    path = tmp_path / "assignments.json"
    path.write_text(json.dumps(data), encoding="utf-8")
    return path


@pytest.fixture
def auth(tmp_path):
    return AuthService(Settings(assignments_file=write_assignments(tmp_path, ASSIGNMENTS)))


def mock_identity_provider(auth, monkeypatch, groups, subject):
    """Inicia un login y simula a Keycloak devolviendo un id_token firmado con esos grupos."""
from app.security.auth import AuthService, Principal, Session
from app.ws.manager import ConnectionManager


@pytest.fixture
def auth(tmp_path):
    assignments = tmp_path / "assignments.json"
    assignments.write_text(json.dumps({"user-1": ["VOLVO-9800-01"]}), encoding="utf-8")
    return AuthService(Settings(assignments_file=assignments))


@pytest.mark.parametrize(
    ("groups", "subject", "accepted"),
    [
        (["/tecnicos-volvo"], "user-1", True),
        (["/responsables"], "user-1", True),
        (["/choferes"], "user-1", True),
        (["/choferes"], "unknown", False),
        (["/choferes", "/responsables"], "user-1", False),
        (["/otro"], "user-1", False),
    ],
)
async def test_oidc_groups_and_assignments(auth, monkeypatch, groups, subject, accepted):
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public_key = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(private_key.public_key()))
    public_key["kid"] = "test-key"
    state, url = auth.begin_login()
    nonce = parse_qs(urlparse(url).query)["nonce"][0]
    parameters = parse_qs(urlparse(url).query)
    assert parameters["code_challenge_method"] == ["S256"]
    nonce = parameters["nonce"][0]
    token = jwt.encode({
        "iss": auth.settings.oidc_issuer, "aud": auth.settings.oidc_client_id,
        "sub": subject, "iat": int(time.time()), "exp": int(time.time()) + 600,
        "nonce": nonce, "groups": groups, "preferred_username": "demo",
    }, private_key, algorithm="RS256", headers={"kid": "test-key"})

    def handle(request):
        if request.url.path.endswith("/token"):
            assert b"code_verifier=" in request.content
            return httpx.Response(200, json={"id_token": token})
        return httpx.Response(200, json={"keys": [public_key]})

    original = httpx.AsyncClient
    monkeypatch.setattr("app.security.auth.httpx.AsyncClient", lambda **kwargs: original(
        transport=httpx.MockTransport(handle), **kwargs,
    ))
    return state, url


@pytest.mark.parametrize(
    "data",
    [
        {"user-1": ["VOLVO-9800-01"]},  # formato anterior
        {**ASSIGNMENTS, "usuarios": {"x": {"empresa": "desconocida"}}},
        {**ASSIGNMENTS, "usuarios": {"x": {"empresa": "norte", "bus": "VOLVO-9800-01"}}},
        {**ASSIGNMENTS, "usuarios": {"x": {"rol": "tecnico"}}},
        {
            "empresas": {
                "a": {"nombre": "A", "buses": ["VOLVO-9800-01"]},
                "b": {"nombre": "B", "buses": ["VOLVO-9800-01"]},
            },
            "usuarios": {},
        },
    ],
)
def test_invalid_assignments_are_rejected(tmp_path, data):
    with pytest.raises(ValueError):
        load_assignments(write_assignments(tmp_path, data))


@pytest.mark.parametrize(
    ("groups", "subject", "error_code"),
    [
        (["/choferes"], "resp", "sin_unidad"),
        (["/choferes", "/responsables"], "chofer", "sin_rol"),
        (["/otro"], "chofer", "sin_rol"),
        (["/choferes"], "unknown", "sin_unidad"),
    ],
)
async def test_login_errors_carry_fixed_codes(auth, monkeypatch, groups, subject, error_code):
    state, _ = mock_identity_provider(auth, monkeypatch, groups, subject)
    with pytest.raises(LoginError) as info:
        await auth.finish_login(state, "code")
    assert info.value.code == error_code


@pytest.mark.parametrize(
    ("query", "cookie", "expected"),
    [
        ("?error=access_denied&state=s", "s", "/?error=cancelado"),
        ("?state=s&code=c", "otro", "/?error=sesion_vencida"),
        ("?state=s&code=c", "s", "/?error=sesion_vencida"),  # intento desconocido o vencido
        ("", "", "/?error=sesion_vencida"),
    ],
)
def test_callback_redirects_with_error_code(auth, query, cookie, expected):
    app.state.auth = auth
    client = TestClient(app, base_url="https://localhost")
    if cookie:
        client.cookies.set("volvo_login_state", cookie)
    response = client.get(f"/api/auth/callback{query}", follow_redirects=False)
    assert response.status_code == 303
    assert response.headers["location"] == expected
    assert "volvo_session" not in response.cookies


@pytest.mark.parametrize(
    ("groups", "subject", "buses", "empresas"),
    [
        (["/tecnicos-volvo"], "tec", ALL, ["omnibus", "norte"]),
        (["/responsables"], "resp", OMNIBUS, ["omnibus"]),
        (["/choferes"], "chofer", CHOFER, ["omnibus"]),
        # El alcance lo decide el rol que llega en el token (grupo de Keycloak), no la entrada del archivo.
        (["/tecnicos-volvo"], "resp", ALL, ["omnibus", "norte"]),
        (["/responsables"], "chofer", OMNIBUS, ["omnibus"]),
        (["/choferes"], "resp", None, None),  # chofer sin unidad asignada
        (["/responsables"], "tec", None, None),  # responsable sin empresa
        (["/choferes"], "unknown", None, None),
        (["/choferes", "/responsables"], "chofer", None, None),
        (["/otro"], "chofer", None, None),
    ],
)
async def test_oidc_groups_and_assignments(auth, monkeypatch, groups, subject, buses, empresas):
    accepted = buses is not None
    state, url = mock_identity_provider(auth, monkeypatch, groups, subject)
    assert parse_qs(urlparse(url).query)["code_challenge_method"] == ["S256"]
    if accepted:
        session_id = await auth.finish_login(state, "code")
        session = auth.session(session_id)
        assert session is not None
        assert session.principal.buses == buses
        assert [e.id for e in session.principal.empresas] == empresas
        assert session.principal.buses == {"VOLVO-9800-01"}
    else:
        with pytest.raises(ValueError):
            await auth.finish_login(state, "code")
    with pytest.raises(ValueError):
        await auth.finish_login(state, "code")


class FakeSocket:
    def __init__(self):
        self.messages = []
        self.closed = False

    async def accept(self):
        pass

    async def close(self, code):
        self.closed = True

    async def send_text(self, text):
        self.messages.append(json.loads(text))


async def test_broadcast_respects_bus_and_revocation(auth):
    now = datetime.now(UTC)
    auth.sessions["allowed"] = Session(Principal("user-1", "demo", "chofer", frozenset({"VOLVO-9800-01"})),
                                       time.time() + 60)
    auth.sessions["other"] = Session(Principal("user-2", "demo", "chofer", frozenset({"VOLVO-9800-02"})),
                                     time.time() + 60)
    manager = ConnectionManager(auth)
    allowed = FakeSocket()
    other = FakeSocket()
    await manager.connect(allowed, "allowed")
    await manager.connect(other, "other")
    event = LiveEnvelope(type="telemetry", data=TelemetryEvent(
        bus_id="VOLVO-9800-01", seq=1, timestamp=now, received_at=now,
        sensores=Sensores(ac_temp_c=20, wc_nivel_pct=50, wc_puerta_abierta=False, luz_interior_lux=300),
    ))
    await manager.broadcast(event)
    assert len(allowed.messages) == 1
    assert other.messages == []
    await manager.broadcast(LiveEnvelope(type="security_event", data=SecurityEvent(
        tipo="firma_invalida", severidad="advertencia", bus_id="VOLVO-9800-01", ocurrido_en=now,
    )))
    assert len(allowed.messages) == 1
    assert other.messages == []
    auth.logout("allowed")
    await manager.broadcast(event)
    assert allowed.closed
    assert len(allowed.messages) == 1


def test_http_and_websocket_reject_unauthorized(auth, monkeypatch):
    async def audit_insert(target, event):
        pass

    monkeypatch.setattr("app.api.audit_middleware.insert_audit", audit_insert)
    monkeypatch.setattr("app.api.auth.insert_audit", audit_insert)
    monkeypatch.setattr("app.main.insert_audit", audit_insert)
    app.state.auth = auth
    app.state.ws = ConnectionManager(auth)
    app.state.db = SimpleNamespace(writer=object())
def test_http_and_websocket_reject_unauthorized(auth):
    app.state.auth = auth
    app.state.ws = ConnectionManager(auth)
    client = TestClient(app, base_url="https://localhost")
    assert client.get("/api/auth/me").status_code == 401
    assert client.post("/api/auth/logout", headers={"origin": "https://evil.example"}).status_code == 403
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("/ws/live", headers={"origin": "https://localhost"}):
            pass
    auth.sessions["valid"] = Session(Principal("user-1", "demo", "chofer", frozenset({"VOLVO-9800-01"})),
                                     time.time() + 60)
    client.cookies.set("volvo_session", "valid")
    me = client.get("/api/auth/me").json()
    assert me["role"] == "chofer"
    assert me["empresas"] == []
    assert client.get("/api/auth/me").json()["role"] == "chofer"
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("/ws/live", headers={"origin": "https://evil.example"}):
            pass
    with client.websocket_connect("/ws/live", headers={"origin": "https://localhost"}):
        pass
    assert client.post("/api/auth/logout", headers={"origin": "https://localhost"}).status_code == 204
    assert client.get("/api/auth/me").status_code == 401
