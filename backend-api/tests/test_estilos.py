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
    """BD en memoria con la misma semántica que app/db/repository.py (biblioteca + asignaciones)."""
    import asyncpg

    data: dict = {"lib": {}, "asig": {}, "hist": [], "seq": 0}

    def visibles(empresas):
        return [
            e for e in data["lib"].values() if not e["eliminado"] and e["empresa_id"] in (None, *empresas)
        ]

    async def biblioteca(db, empresas):
        out = []
        for e in visibles(list(empresas)):
            uso = [f"{a}:{r}" for (a, r), i in data["asig"].items() if i == e["id"]]
            out.append({**{k: v for k, v in e.items() if k != "eliminado"}, "en_uso": uso})
        return out

    async def estilo_por_id(db, i):
        e = data["lib"].get(i)
        return None if e is None or e["eliminado"] else {k: v for k, v in e.items() if k != "eliminado"}

    async def asignaciones(db, empresas, buses):
        return [
            {"ambito": a, "ref": r, "estilo_id": i}
            for (a, r), i in data["asig"].items()
            if (a == "empresa" and r in empresas) or (a == "bus" and r in buses)
        ]

    def nombre_libre(nombre, empresa_id, salvo=None):
        if any(
            e["nombre"].lower() == nombre.lower()
            and e["empresa_id"] == empresa_id
            and not e["eliminado"]
            and e["id"] != salvo
            for e in data["lib"].values()
        ):
            raise asyncpg.UniqueViolationError("nombre repetido")

    async def crear_estilo(db, nombre, empresa_id, estilo, usuario, sujeto, auditoria):
        nombre_libre(nombre, empresa_id)
        data["seq"] += 1
        e = {
            "id": data["seq"],
            "nombre": nombre,
            "empresa_id": empresa_id,
            "estilo": estilo,
            "creado_por": usuario,
            "actualizado_por": usuario,
            "creado_en": None,
            "actualizado_en": None,
            "eliminado": False,
        }
        data["lib"][e["id"]] = e
        data["hist"].append(
            {
                "id": len(data["hist"]) + 1,
                "estilo_id": e["id"],
                "accion": "crear",
                "nombre": nombre,
                "estilo": estilo,
            }
        )
        return {k: v for k, v in e.items() if k != "eliminado"}

    async def editar_estilo(db, i, nombre, estilo, accion, usuario, sujeto, auditoria):
        e = data["lib"].get(i)
        if e is None or e["eliminado"]:
            return None
        if nombre is not None:
            nombre_libre(nombre, e["empresa_id"], salvo=i)
            e["nombre"] = nombre
        if estilo is not None:
            e["estilo"] = estilo
        data["hist"].append(
            {
                "id": len(data["hist"]) + 1,
                "estilo_id": i,
                "accion": accion,
                "nombre": e["nombre"],
                "estilo": e["estilo"],
            }
        )
        return {k: v for k, v in e.items() if k != "eliminado"}

    async def eliminar_estilo(db, i, usuario, sujeto, auditoria):
        e = data["lib"].get(i)
        if e is None or e["eliminado"]:
            return None
        e["eliminado"] = True
        quitados = [k for k, v in data["asig"].items() if v == i]
        for k in quitados:
            data["asig"][k] = None
        return [f"{a}:{r}" for a, r in quitados]

    async def asignar_estilo(db, ambito, ref, estilo_id, usuario, sujeto, auditoria):
        data["asig"][(ambito, ref)] = estilo_id
        return {"ambito": ambito, "ref": ref, "estilo_id": estilo_id}

    async def versiones_estilo(db, i, limite=30):
        return [
            {"id": h["id"], "accion": h["accion"], "nombre": h["nombre"]}
            for h in reversed(data["hist"])
            if h["estilo_id"] == i
        ]

    async def version_estilo(db, i, vid):
        h = next((h for h in data["hist"] if h["id"] == vid and h["estilo_id"] == i), None)
        return {"nombre": h["nombre"], "estilo": h["estilo"]} if h else None

    for f in [
        biblioteca,
        estilo_por_id,
        asignaciones,
        crear_estilo,
        editar_estilo,
        eliminar_estilo,
        asignar_estilo,
        versiones_estilo,
        version_estilo,
    ]:
        monkeypatch.setattr(repository, f.__name__, f)
    return data


@pytest.fixture
def client(tmp_path, store, monkeypatch):
    path = tmp_path / "assignments.json"
    path.write_text(
        json.dumps(
            {
                "empresas": {
                    "tec-laguna": {"nombre": "Tec Laguna", "buses": list(TEC.buses)},
                    "omnibus": {"nombre": "Omnibus", "buses": list(OMNI.buses)},
                },
                "usuarios": {},
            }
        ),
        encoding="utf-8",
    )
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


def crear(client, token, nombre, **extra):
    return as_(client, token).post(
        "/api/estilos/biblioteca", json={"nombre": nombre, "estilo": ESTILO, **extra}, headers=ORIGIN
    )


def test_crear_y_ambito(client):
    g = crear(client, "tec", "  Gatos   Negros 2026 ").json()
    assert g["nombre"] == "Gatos Negros 2026" and g["empresa_id"] is None  # técnico: para todas
    r = crear(client, "resp", "Tec Navidad", empresa_id="omnibus").json()
    assert r["empresa_id"] == "tec-laguna"  # el responsable no elige: siempre su empresa
    assert crear(client, "chofer", "X").status_code == 403
    assert crear(client, "tec", "gatos negros 2026").status_code == 409  # nombre repetido (sin mayúsculas)
    assert crear(client, "tec", "Para Omnibus", empresa_id="omnibus").json()["empresa_id"] == "omnibus"
    assert crear(client, "tec", "x" * 61).status_code == 422


def test_visibilidad_y_gestion(client):
    crear(client, "tec", "General")
    crear(client, "tec", "Solo Omnibus", empresa_id="omnibus")
    crear(client, "resp", "De Tec")
    vista = {
        e["nombre"]: e["gestionable"] for e in as_(client, "resp").get("/api/estilos").json()["biblioteca"]
    }
    assert vista == {"General": False, "De Tec": True}  # no ve el de Omnibus; el general lo usa sin editarlo
    assert len(as_(client, "tec").get("/api/estilos").json()["biblioteca"]) == 3


def test_editar_renombrar_y_permisos(client):
    general = crear(client, "tec", "General").json()["id"]
    propio = crear(client, "resp", "De Tec").json()["id"]
    url = "/api/estilos/biblioteca/{}"
    assert (
        as_(client, "resp").put(url.format(general), json={"nombre": "Hack"}, headers=ORIGIN).status_code
        == 403
    )
    r = as_(client, "resp").put(url.format(propio), json={"nombre": "De Tec v2"}, headers=ORIGIN)
    assert r.status_code == 200 and r.json()["nombre"] == "De Tec v2"
    nuevo = {**ESTILO, "alta": "#ff0000"}
    assert (
        as_(client, "tec")
        .put(url.format(propio), json={"estilo": nuevo}, headers=ORIGIN)
        .json()["estilo"]["alta"]
        == "#ff0000"
    )
    assert as_(client, "tec").put(url.format(propio), json={}, headers=ORIGIN).status_code == 422


def test_asignar_y_heredar(client):
    general = crear(client, "tec", "General").json()["id"]
    omni = crear(client, "tec", "Solo Omnibus", empresa_id="omnibus").json()["id"]
    put_ = lambda tok, url, i: put(client, tok, url, {"estilo_id": i})  # noqa: E731
    assert put_("resp", "/api/estilos/bus/VOLVO-9800-01", general).status_code == 200
    assert put_("resp", "/api/estilos/empresa/tec-laguna", general).status_code == 200
    # Un estilo de otra empresa no se puede aplicar aquí; tampoco uno inexistente.
    assert put_("tec", "/api/estilos/bus/VOLVO-9800-01", omni).status_code == 422
    assert put_("tec", "/api/estilos/bus/VOLVO-9800-01", 999).status_code == 422
    # Permisos de asignación
    assert put_("resp", "/api/estilos/bus/VOLVO-9800-03", general).status_code == 403
    assert put_("chofer", "/api/estilos/bus/VOLVO-9800-01", general).status_code == 403
    asig = as_(client, "chofer").get("/api/estilos").json()["asignaciones"]
    assert asig == {"empresas": {"tec-laguna": general}, "buses": {"VOLVO-9800-01": general}}
    assert put_("tec", "/api/estilos/bus/VOLVO-9800-01", None).json()["estilo_id"] is None  # heredar


def test_eliminar_quita_asignaciones(client):
    i = crear(client, "resp", "Temporal").json()["id"]
    put(client, "resp", "/api/estilos/bus/VOLVO-9800-02", {"estilo_id": i})
    r = as_(client, "resp").delete(f"/api/estilos/biblioteca/{i}", headers=ORIGIN).json()
    assert r["quitado_de"] == ["bus:VOLVO-9800-02"]
    assert all(e["id"] != i for e in as_(client, "tec").get("/api/estilos").json()["biblioteca"])
    assert as_(client, "tec").delete(f"/api/estilos/biblioteca/{i}", headers=ORIGIN).status_code == 404


def test_versiones_y_restaurar(client):
    i = crear(client, "tec", "Con historia").json()["id"]
    base = f"/api/estilos/biblioteca/{i}"
    as_(client, "tec").put(base, json={"estilo": {**ESTILO, "alta": "#ff0000"}}, headers=ORIGIN)
    versiones = as_(client, "tec").get(f"{base}/versiones").json()
    assert [v["accion"] for v in versiones] == ["editar", "crear"]
    r = as_(client, "tec").post(f"{base}/versiones/{versiones[-1]['id']}/restaurar", headers=ORIGIN).json()
    assert r["estilo"]["alta"] == "#c9b27c"
    assert as_(client, "tec").post(f"{base}/versiones/999/restaurar", headers=ORIGIN).status_code == 404


def test_origen_y_validacion(client):
    ajeno = {"origin": "https://evil.example"}
    assert (
        as_(client, "tec")
        .post("/api/estilos/biblioteca", json={"nombre": "x", "estilo": ESTILO}, headers=ajeno)
        .status_code
        == 403
    )
    assert crear(client, "tec", "Malo", estilo=None).status_code == 422
    malo = {"nombre": "Malo", "estilo": {**ESTILO, "alta": "red"}}
    assert as_(client, "tec").post("/api/estilos/biblioteca", json=malo, headers=ORIGIN).status_code == 422


def test_aviso_en_vivo_por_empresa(client):
    crear(client, "resp", "De Tec")
    assert app.state.ws.sent[-1].type == "estilos" and app.state.ws.sent[-1].data.empresas == ["tec-laguna"]
    crear(client, "tec", "General")
    assert app.state.ws.sent[-1].data.empresas is None  # afecta a todas


def _png(ancho: int, alto: int) -> str:
    import base64
    import struct
    import zlib

    def chunk(tipo: bytes, datos: bytes) -> bytes:
        crc = struct.pack(">I", zlib.crc32(tipo + datos) & 0xFFFFFFFF)
        return struct.pack(">I", len(datos)) + tipo + datos + crc

    filas = b"".join(b"\x00" + b"\x00\x00\x00\x00" * ancho for _ in range(alto))
    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", ancho, alto, 8, 6, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(filas))
        + chunk(b"IEND", b"")
    )
    return "data:image/png;base64," + base64.b64encode(png).decode()


def test_arte_del_costado(client):
    url = "/api/estilos/biblioteca"
    ok = {"nombre": "Con arte", "estilo": {**ESTILO, "arte": _png(1280, 256)}}
    assert as_(client, "tec").post(url, json=ok, headers=ORIGIN).status_code == 201
    for malo in [
        "data:image/svg+xml;base64,PHN2Zz48c2NyaXB0Pjwvc2NyaXB0Pjwvc3ZnPg==",  # SVG con <script>
        "data:image/png;base64,R0lGODlhAQABAAAAACw=",  # GIF disfrazado de PNG
        _png(4096, 256),  # demasiado grande
        "https://evil.example/logo.png",  # URL externa
    ]:
        cuerpo = {"nombre": "Malo", "estilo": {**ESTILO, "arte": malo}}
        assert as_(client, "tec").post(url, json=cuerpo, headers=ORIGIN).status_code == 422


def test_sin_migrar_responde_claro(client, monkeypatch):
    import asyncpg

    async def sin_tabla(*a, **k):
        raise asyncpg.UndefinedTableError('relation "telematica.estilos" does not exist')

    monkeypatch.setattr(repository, "biblioteca", sin_tabla)
    r = as_(client, "tec").get("/api/estilos")
    assert r.status_code == 503 and "make migrar" in r.json()["detail"]
