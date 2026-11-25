"""Notificaciones push: política por rol, anti-spam, contenido mínimo, alcance y API de suscripción."""

import json
import time
from datetime import UTC, datetime
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.contracts import AlertEvent
from app.db import push
from app.main import app
from app.notifications import policy
from app.notifications.dispatcher import Despachador
from app.security.auth import AuthService, Empresa, Principal, Session

ORIGIN = {"origin": "https://localhost"}
FCM = "https://fcm.googleapis.com/fcm/send/"
TEC = Empresa("tec-laguna", "Tec Laguna", ("VOLVO-9800-01", "VOLVO-9800-02"))
OMNI = Empresa("omnibus", "Omnibus", ("VOLVO-9800-03",))


def alerta(bus="VOLVO-9800-01", tipo="salida_emergencia_abierta", severidad="critica", mensaje="x"):
    return AlertEvent(bus_id=bus, seq=1, tipo=tipo, severidad=severidad, mensaje=mensaje,
                      creada_en=datetime.now(UTC))


def sus(sujeto, rol, n=0):
    return push.Suscripcion(sujeto, rol, f"{FCM}{sujeto}-{n}", "BAAA", "auth")


@pytest.fixture
def auth(tmp_path):
    path = tmp_path / "assignments.json"
    path.write_text(json.dumps({
        "empresas": {
            "tec-laguna": {"nombre": TEC.nombre, "buses": list(TEC.buses)},
            "omnibus": {"nombre": OMNI.nombre, "buses": list(OMNI.buses)},
        },
        "usuarios": {
            "tec": {},
            "resp": {"empresa": "tec-laguna"},
            "resp-omni": {"empresa": "omnibus"},
            "chofer": {"empresa": "tec-laguna", "bus": "VOLVO-9800-01"},
        },
    }), encoding="utf-8")
    return AuthService(Settings(assignments_file=path))


# ------------------------------------------------------------------ política
@pytest.mark.parametrize(
    ("rol", "severidad", "recibe"),
    [
        ("tecnico", "critica", True), ("tecnico", "advertencia", False),
        ("responsable", "critica", True), ("responsable", "advertencia", True),
        ("responsable", "info", False),
        ("chofer", "critica", False), ("chofer", "advertencia", False),  # va manejando
    ],
)
def test_politica_por_rol(rol, severidad, recibe):
    assert policy.recibe(rol, severidad) is recibe


def test_contenido_sin_valores_de_sensores():
    p = policy.payload(alerta(tipo="ac_temp_alta", severidad="advertencia",
                              mensaje="Aire acondicionado alto: 31.4 °C (máx. 28 °C)"))
    assert p["title"] == "Atención · VOLVO-9800-01"
    assert p["body"] == "Aire acondicionado por encima del rango"
    assert not any(c.isdigit() for c in str(p["body"]))
    assert p["tag"] == "VOLVO-9800-01:ac_temp_alta"
    assert policy.payload(alerta(tipo="tipo_nuevo"))["body"] == policy.ETIQUETA_GENERICA


def test_enfriamiento():
    e = policy.Enfriamiento(segundos=600)
    assert e.permitir("B1", "t", ahora=0)
    assert not e.permitir("B1", "t", ahora=599)
    assert e.permitir("B1", "otro", ahora=10)  # otra alerta de la misma unidad
    assert e.permitir("B2", "t", ahora=10)     # misma alerta en otra unidad
    assert e.permitir("B1", "t", ahora=601)


def test_endpoint_permitido():
    assert policy.endpoint_permitido(FCM + "abc")
    assert not policy.endpoint_permitido("https://intranet.local/x")
    assert not policy.endpoint_permitido("https://fcm.googleapis.com.evil.example/x")
    assert not policy.endpoint_permitido("http://fcm.googleapis.com/x")
    assert not policy.endpoint_permitido(FCM + "x" * 2000)


# ------------------------------------------------------------------ despacho
def test_destinatarios_por_rol_y_alcance(auth):
    d = Despachador(None, auth, "http://notifier")
    subs = [sus("tec", "tecnico"), sus("resp", "responsable"), sus("resp-omni", "responsable"),
            sus("chofer", "chofer")]
    nombres = lambda a: [s.sujeto for s in d.destinatarios(a, subs)]  # noqa: E731
    assert nombres(alerta("VOLVO-9800-01", severidad="critica")) == ["tec", "resp"]
    assert nombres(alerta("VOLVO-9800-03", severidad="critica")) == ["tec", "resp-omni"]
    assert nombres(alerta("VOLVO-9800-02", tipo="ac_temp_alta", severidad="advertencia")) == ["resp"]
    assert nombres(alerta(severidad="info", tipo="cabina_humedad_alta")) == []


def test_encolar_ignora_severidades_que_nadie_recibe(auth):
    d = Despachador(None, auth, "http://notifier")
    d.encolar(alerta(severidad="info", tipo="cabina_humedad_alta"))
    d.encolar(alerta())
    assert d.cola.qsize() == 1


def notifier_falso(estados):
    enviados = []

    def handle(request):
        if request.url.path == "/clave-publica":
            return httpx.Response(200, json={"clave": "BPUB"})
        enviados.append(json.loads(request.content))
        return httpx.Response(estados.pop(0) if estados else 202)

    return enviados, httpx.AsyncClient(transport=httpx.MockTransport(handle))


async def test_notificar_envia_una_vez_y_limpia_vencidas(auth, monkeypatch):
    subs = [sus("tec", "tecnico"), sus("resp", "responsable")]
    borradas = []

    async def todas(db):
        return subs

    async def borrar_endpoint(db, endpoint):
        borradas.append(endpoint)

    monkeypatch.setattr(push, "todas", todas)
    monkeypatch.setattr(push, "borrar_endpoint", borrar_endpoint)
    enviados, cliente = notifier_falso([202, 410])
    d = Despachador(SimpleNamespace(), auth, "http://notifier", cliente)

    assert await d.notificar(alerta()) == 1
    assert [e["suscripcion"]["endpoint"] for e in enviados] == [subs[0].endpoint, subs[1].endpoint]
    assert enviados[0]["urgencia"] == "high"
    assert enviados[0]["datos"]["body"] == "Salida de emergencia abierta"
    assert borradas == [subs[1].endpoint]  # el navegador la revocó (410)
    # Misma alerta otra vez (p. ej. la puerta abre y cierra): no se repite dentro del enfriamiento.
    assert await d.notificar(alerta()) == 0
    assert len(enviados) == 2
    assert await d.clave_publica() == "BPUB"


async def test_notifier_caido_no_rompe_el_despacho(auth, monkeypatch):
    async def todas(db):
        return [sus("tec", "tecnico")]

    def caido(request):
        raise httpx.ConnectError("sin red")

    monkeypatch.setattr(push, "todas", todas)
    d = Despachador(SimpleNamespace(), auth, "http://notifier",
                    httpx.AsyncClient(transport=httpx.MockTransport(caido)))
    assert await d.notificar(alerta()) == 0


# ------------------------------------------------------------------ API
@pytest.fixture
def client(auth, monkeypatch):
    for token, role, empresas in [
        ("tec", "tecnico", (TEC, OMNI)), ("resp", "responsable", (TEC,)),
        ("chofer", "chofer", (Empresa(TEC.id, TEC.nombre, ("VOLVO-9800-01",)),)),
    ]:
        buses = frozenset(b for e in empresas for b in e.buses)
        auth.sessions[token] = Session(Principal(token, token, role, buses, empresas), time.time() + 60)
    tabla: dict[str, push.Suscripcion] = {}

    async def guardar(db, s):
        tabla[s.endpoint] = s

    async def borrar(db, sujeto, endpoint):
        if tabla.get(endpoint) and tabla[endpoint].sujeto == sujeto:
            del tabla[endpoint]
            return True
        return False

    async def de_usuario(db, sujeto):
        return [s for s in tabla.values() if s.sujeto == sujeto]

    async def audit_insert(target, event):
        pass

    monkeypatch.setattr(push, "guardar", guardar)
    monkeypatch.setattr(push, "borrar", borrar)
    monkeypatch.setattr(push, "de_usuario", de_usuario)
    monkeypatch.setattr("app.api.audit_middleware.insert_audit", audit_insert)
    enviados, cliente = notifier_falso([])
    app.state.auth = auth
    app.state.db = SimpleNamespace(writer=object())
    app.state.notificaciones = Despachador(app.state.db, auth, "http://notifier", cliente)
    c = TestClient(app, base_url="https://localhost")
    c.tabla, c.enviados = tabla, enviados  # type: ignore[attr-defined]
    yield c
    app.state.db = None
    app.state.notificaciones = None


def as_(client, token):
    client.cookies.set("volvo_session", token)
    return client


SUS_JSON = {
    "endpoint": FCM + "navegador-1", "expirationTime": None, "keys": {"p256dh": "BAAA", "auth": "aZ_-"},
}


def test_estado_por_rol(client):
    assert as_(client, "chofer").get("/api/notificaciones").json() == {"aplica": False, "severidades": []}
    r = as_(client, "resp").get("/api/notificaciones").json()
    assert r["aplica"] and r["clave_publica"] == "BPUB" and r["severidades"] == ["advertencia", "critica"]
    assert as_(client, "tec").get("/api/notificaciones").json()["severidades"] == ["critica"]
    client.cookies.clear()
    assert client.get("/api/notificaciones").status_code == 401


def test_suscribir_probar_y_dar_de_baja(client):
    c = as_(client, "resp")
    assert c.post("/api/notificaciones/suscripcion", json=SUS_JSON, headers=ORIGIN).status_code == 204
    assert client.tabla[SUS_JSON["endpoint"]].rol == "responsable"
    assert c.get("/api/notificaciones").json()["navegadores"] == 1
    assert c.post("/api/notificaciones/prueba", headers=ORIGIN).json() == {"enviadas": 1}
    assert client.enviados[0]["datos"]["tag"] == "prueba"
    # Otro usuario no puede dar de baja la suscripción ajena.
    as_(client, "tec").request("DELETE", "/api/notificaciones/suscripcion",
                               json={"endpoint": SUS_JSON["endpoint"]}, headers=ORIGIN)
    assert SUS_JSON["endpoint"] in client.tabla
    as_(client, "resp").request("DELETE", "/api/notificaciones/suscripcion",
                                json={"endpoint": SUS_JSON["endpoint"]}, headers=ORIGIN)
    assert client.tabla == {}


@pytest.mark.parametrize(
    ("token", "body", "headers", "estado"),
    [
        ("resp", SUS_JSON, {"origin": "https://evil.example"}, 403),  # CSRF
        ("chofer", SUS_JSON, ORIGIN, 403),                              # su rol no recibe
        ("resp", {**SUS_JSON, "endpoint": "https://intranet.local/x"}, ORIGIN, 422),  # SSRF
        ("resp", {**SUS_JSON, "keys": {"p256dh": "<script>", "auth": "a"}}, ORIGIN, 422),
    ],
)
def test_suscribir_rechazos(client, token, body, headers, estado):
    r = as_(client, token).post("/api/notificaciones/suscripcion", json=body, headers=headers)
    assert r.status_code == estado
    assert client.tabla == {}



# ------------------------------------------------------------------ correo (solo críticas)
def test_correo_minimo_sin_valores():
    a = alerta(tipo="extintor_sin_presion", mensaje="Extintor sin presión: reemplazar")
    a = a.model_copy(update={"creada_en": datetime(2026, 11, 24, 18, 5, tzinfo=UTC)})
    c = policy.correo(a, "https://telematica.example", "America/Mexico_City")
    assert c["asunto"] == "Alerta crítica · VOLVO-9800-01 — Extintor sin presión"
    assert "24/11/2026 12:05" in c["texto"]  # hora del centro de México
    assert "https://telematica.example/" in c["texto"]


def notifier_con_correo(estado_correo=202):
    peticiones = []

    def handle(request):
        peticiones.append((request.url.path, json.loads(request.content) if request.content else None))
        if request.url.path == "/clave-publica":
            return httpx.Response(200, json={"clave": "BPUB"})
        if request.url.path == "/correo":
            if request.method == "GET":
                return httpx.Response(200, json={"configurado": estado_correo == 202})
            return httpx.Response(estado_correo)
        return httpx.Response(202)

    return peticiones, httpx.AsyncClient(transport=httpx.MockTransport(handle))


async def test_critica_tambien_va_por_correo_una_sola_vez(auth, monkeypatch):
    async def todas(db):
        return []

    monkeypatch.setattr(push, "todas", todas)
    peticiones, cliente = notifier_con_correo()
    d = Despachador(SimpleNamespace(), auth, "http://notifier", cliente, correos=["a@example.com"])
    await d.notificar(alerta())
    await d.notificar(alerta())  # repetida: enfriamiento
    await d.notificar(alerta(bus="VOLVO-9800-02", tipo="ac_temp_alta", severidad="advertencia"))
    correos = [c for ruta, c in peticiones if ruta == "/correo"]
    assert len(correos) == 1
    assert correos[0]["para"] == ["a@example.com"]
    assert correos[0]["asunto"].startswith("Alerta crítica · VOLVO-9800-01")


def test_encolar_critica_con_correo_aunque_nadie_tenga_push(auth):
    d = Despachador(None, auth, "http://notifier", correos=["a@example.com"])
    d.encolar(alerta())
    assert d.cola.qsize() == 1


def test_correo_prueba_solo_tecnico_y_configurado(client):
    d = app.state.notificaciones
    peticiones, d.cliente = notifier_con_correo()
    d.correos = ["a@example.com"]
    assert as_(client, "tec").get("/api/notificaciones").json()["correo"] is True
    assert "correo" not in as_(client, "resp").get("/api/notificaciones").json()
    assert as_(client, "resp").post("/api/notificaciones/correo-prueba", headers=ORIGIN).status_code == 403
    assert as_(client, "tec").post("/api/notificaciones/correo-prueba",
                                   headers={"origin": "https://evil.example"}).status_code == 403
    r = as_(client, "tec").post("/api/notificaciones/correo-prueba", headers=ORIGIN)
    assert r.json() == {"enviados": 1}
    d.correos = []
    assert as_(client, "tec").post("/api/notificaciones/correo-prueba", headers=ORIGIN).status_code == 503
