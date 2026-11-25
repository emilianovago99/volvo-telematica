"""Estilo visual de los autobuses: quién edita qué, validación, herencia y difusión en vivo."""

import json
import time
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.db import repository
from app.main import app
from app.security.auth import AuthService, Empresa, Principal, Session

ORIGIN = {"origin": "https://localhost"}
TEC = Empresa("tec-laguna", "Tec Laguna", ("VOLVO-9800-01", "VOLVO-9800-02"))
OMNI = Empresa("omnibus", "Omnibus", ("VOLVO-9800-03",))

ESTILO = {
    "base": "tec-laguna",
    "alta": "#C9B27C",
    "baja": "#b59c66",
    "linea": "#15171a",
    "linea_altura": "media",
    "franjas": ["#3f74d6"],
    "trim": "#16181b",
    "aire": "#d3bd88",
    "letrero": "#22c55e",
    "rotulacion": "#16181b",
    "escudo": True,
}


class FakeWS:
    def __init__(self):
        self.sent = []

    async def broadcast(self, env):
        self.sent.append(env)


@pytest.fixture
def store(monkeypatch):
    data: dict = {}

    async def estilos(db, empresa_ids, bus_ids):
        return [
            {"ambito": a, "ref": r, **v}
            for (a, r), v in data.items()
            if (a == "empresa" and r in empresa_ids) or (a == "bus" and r in bus_ids)
        ]

    async def guardar_estilo(db, ambito, ref, estilo, usuario, sujeto, auditoria):
        auditoria.detalle["ref"] = ref
        data[(ambito, ref)] = {"estilo": estilo, "actualizado_en": None, "actualizado_por": usuario}
        return {"ambito": ambito, "ref": ref, **data[(ambito, ref)]}

    monkeypatch.setattr(repository, "estilos", estilos)
    monkeypatch.setattr(repository, "guardar_estilo", guardar_estilo)
    return data


@pytest.fixture
def client(tmp_path, store, monkeypatch):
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
    app.state.ws = FakeWS()

    async def audit_insert(target, event):
        pass

    monkeypatch.setattr("app.api.audit_middleware.insert_audit", audit_insert)
    app.state.db = SimpleNamespace(writer=object())
    yield TestClient(app, base_url="https://localhost")
    app.state.db = None


def as_(client, token):
    client.cookies.set("volvo_session", token)
    return client


def put(client, token, url, body, headers=ORIGIN):
    return as_(client, token).put(url, json=body, headers=headers)


def test_quien_puede_editar(client):
    body = {"estilo": ESTILO}
    assert put(client, "tec", "/api/estilos/empresa/omnibus", body).status_code == 200
    assert put(client, "resp", "/api/estilos/empresa/tec-laguna", body).status_code == 200
    assert put(client, "resp", "/api/estilos/bus/VOLVO-9800-02", body).status_code == 200
    # El responsable no toca otra empresa ni sus unidades; el chofer no edita.
    assert put(client, "resp", "/api/estilos/empresa/omnibus", body).status_code == 403
    assert put(client, "resp", "/api/estilos/bus/VOLVO-9800-03", body).status_code == 403
    assert put(client, "chofer", "/api/estilos/bus/VOLVO-9800-01", body).status_code == 403


def test_validacion_y_normalizacion(client):
    r = put(client, "tec", "/api/estilos/bus/VOLVO-9800-01", {"estilo": ESTILO}).json()
    assert r["estilo"]["alta"] == "#c9b27c"  # colores normalizados a minúsculas
    for malo in [
        {**ESTILO, "alta": "red"},
        {**ESTILO, "alta": "#12345"},
        {**ESTILO, "base": "otra"},
        {**ESTILO, "franjas": ["#000000"] * 4},
        {**ESTILO, "linea_altura": "baja"},
        {**ESTILO, "logo_url": "https://evil.example/x.png"},
    ]:
        assert put(client, "tec", "/api/estilos/bus/VOLVO-9800-01", {"estilo": malo}).status_code == 422


def test_rutas_y_origen(client):
    body = {"estilo": ESTILO}
    assert put(client, "tec", "/api/estilos/flota/x", body).status_code == 404
    assert put(client, "tec", "/api/estilos/empresa/nope", body).status_code == 404
    assert put(client, "tec", "/api/estilos/bus/NO-EXISTE", body).status_code == 404
    ajeno = {"origin": "https://evil.example"}
    assert put(client, "tec", "/api/estilos/empresa/omnibus", body, ajeno).status_code == 403


def test_heredar_y_listado_por_alcance(client):
    put(client, "tec", "/api/estilos/empresa/tec-laguna", {"estilo": ESTILO})
    put(client, "tec", "/api/estilos/bus/VOLVO-9800-03", {"estilo": ESTILO})
    # El chofer solo ve su empresa y su unidad.
    vista = as_(client, "chofer").get("/api/estilos").json()
    assert set(vista["empresas"]) == {"tec-laguna"} and vista["buses"] == {}
    # null = volver a heredar.
    r = put(client, "tec", "/api/estilos/empresa/tec-laguna", {"estilo": None}).json()
    assert r["estilo"] is None


def test_se_difunde_a_la_empresa(client):
    put(client, "resp", "/api/estilos/bus/VOLVO-9800-02", {"estilo": ESTILO})
    env = app.state.ws.sent[-1]
    assert env.type == "estilo" and env.data.empresa_id == "tec-laguna" and env.data.ref == "VOLVO-9800-02"


def _png(ancho: int, alto: int) -> str:
    import base64
    import struct
    import zlib

    def chunk(tipo: bytes, datos: bytes) -> bytes:
        crc = struct.pack(">I", zlib.crc32(tipo + datos) & 0xFFFFFFFF)
        return struct.pack(">I", len(datos)) + tipo + datos + crc

    filas = b"".join(b"\x00" + b"\x00\x00\x00\x00" * ancho for _ in range(alto))
    png = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", ancho, alto, 8, 6, 0, 0, 0))
           + chunk(b"IDAT", zlib.compress(filas)) + chunk(b"IEND", b""))
    return "data:image/png;base64," + base64.b64encode(png).decode()


def test_arte_del_costado(client):
    url = "/api/estilos/bus/VOLVO-9800-01"
    assert put(client, "tec", url, {"estilo": {**ESTILO, "arte": _png(1280, 256)}}).status_code == 200
    for malo in [
        "data:image/svg+xml;base64,PHN2Zz48c2NyaXB0Pjwvc2NyaXB0Pjwvc3ZnPg==",  # SVG con <script>
        "data:image/png;base64,R0lGODlhAQABAAAAACw=",  # GIF disfrazado de PNG
        _png(4096, 256),  # demasiado grande
        "https://evil.example/logo.png",  # URL externa
    ]:
        assert put(client, "tec", url, {"estilo": {**ESTILO, "arte": malo}}).status_code == 422


def test_sin_migrar_responde_claro(client, monkeypatch):
    import asyncpg

    async def sin_tabla(*a, **k):
        raise asyncpg.UndefinedTableError('relation "telematica.estilos" does not exist')

    monkeypatch.setattr(repository, "guardar_estilo", sin_tabla)
    r = put(client, "tec", "/api/estilos/bus/VOLVO-9800-01", {"estilo": ESTILO})
    assert r.status_code == 503 and "make migrar" in r.json()["detail"]
