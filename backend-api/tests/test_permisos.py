"""Permisos de vista (técnico → responsable/chofer; responsable → chofer) y empresas compartidas."""

import json
import time
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.db import repository
from app.main import app
from app.security import permisos
from app.security.auth import AuthService, Empresa, Principal, Session

ORIGIN = {"origin": "https://localhost"}
TEC = Empresa("tec-laguna", "Tec Laguna", ("VOLVO-9800-01", "VOLVO-9800-02"))
OMNI = Empresa("omnibus", "Omnibus", ("VOLVO-9800-03",))


class FakeWS:
    def __init__(self):
        self.sent = []

    async def broadcast(self, env):
        self.sent.append(env)


@pytest.fixture
def store(monkeypatch):
    """BD en memoria para permisos y perfiles de empresa."""
    data = {"permisos": {}, "cuentas": {}, "perfiles": {}, "historial": []}

    async def permisos_vista(db, ids):
        return [{"empresa_id": e, "rol": r, **v} for (e, r), v in data["permisos"].items() if e in ids]

    async def guardar_permisos_vista(db, empresa_id, rol, widgets, exportar, usuario, sujeto, auditoria):
        v = {"widgets": widgets, "exportar": exportar, "actualizado_en": None, "actualizado_por": usuario}
        data["permisos"][(empresa_id, rol)] = v
        data["historial"].append((empresa_id, rol, usuario))
        return {"empresa_id": empresa_id, "rol": rol, **v}

    async def permisos_cuenta(db, sujeto):
        return data["cuentas"].get(sujeto)

    async def guardar_permisos_cuenta(
        db, sujeto, empresa_id, rol, widgets, exportar, usuario, editor, auditoria
    ):
        v = {
            "sujeto": sujeto, "empresa_id": empresa_id, "rol": rol, "widgets": widgets,
            "exportar": exportar, "actualizado_en": None, "actualizado_por": usuario,
        }
        data["cuentas"][sujeto] = v
        data["historial"].append((sujeto, empresa_id, rol, usuario))
        return v

    async def empresas_perfil(db, ids):
        return [{"id": i, **p} for i, p in data["perfiles"].items() if i in ids]

    async def actualizar_empresa_perfil(db, empresa_id, cambios, usuario, sujeto, auditoria):
        p = {"nombre": None, "abrev": None, "color": None, **data["perfiles"].get(empresa_id, {}), **cambios}
        p.update(actualizado_en=None, actualizado_por=usuario)
        data["perfiles"][empresa_id] = p
        return {"id": empresa_id, **p}

    async def summary(db, bus_id, desde, hasta, bucket_s):
        return []

    for name, fn in [
        ("permisos_vista", permisos_vista),
        ("guardar_permisos_vista", guardar_permisos_vista),
        ("permisos_cuenta", permisos_cuenta),
        ("guardar_permisos_cuenta", guardar_permisos_cuenta),
        ("empresas_perfil", empresas_perfil),
        ("actualizar_empresa_perfil", actualizar_empresa_perfil),
        ("telemetry_summary", summary),
    ]:
        monkeypatch.setattr(repository, name, fn)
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
                "usuarios": {
                    "tec": {},
                    "resp": {"empresa": "tec-laguna"},
                    "chofer": {"empresa": "tec-laguna", "bus": "VOLVO-9800-01", "nombre": "Chofer de prueba"},
                    "omni": {"empresa": "omnibus", "bus": "VOLVO-9800-03"},
                },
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
    monkeypatch.setattr("app.api.auth.insert_audit", audit_insert)
    app.state.db = SimpleNamespace(writer=object())
    yield TestClient(app, base_url="https://localhost")
    app.state.db = None


def as_(client, token):
    client.cookies.set("volvo_session", token)
    return client


def test_me_incluye_permisos_por_defecto(client):
    me = as_(client, "chofer").get("/api/auth/me").json()
    assert me["permisos"] == {"widgets": ["alertas", "cobertura"], "exportar": False}
    assert me["otorga"] == []
    assert as_(client, "tec").get("/api/auth/me").json()["otorga"] == ["responsable", "chofer"]
    assert "ciberseguridad" in as_(client, "tec").get("/api/auth/me").json()["permisos"]["widgets"]


def test_jerarquia_de_otorgamiento(client):
    body = {"widgets": ["alertas", "historico"], "exportar": True}
    # Responsable: solo choferes de SU empresa.
    assert (
        as_(client, "resp").put("/api/permisos/tec-laguna/chofer", json=body, headers=ORIGIN).status_code
        == 200
    )
    assert (
        as_(client, "resp").put("/api/permisos/omnibus/chofer", json=body, headers=ORIGIN).status_code == 403
    )
    assert (
        as_(client, "resp").put("/api/permisos/tec-laguna/responsable", json=body, headers=ORIGIN).status_code
        == 403
    )
    # Chofer: nada.
    assert (
        as_(client, "chofer").put("/api/permisos/tec-laguna/chofer", json=body, headers=ORIGIN).status_code
        == 403
    )
    assert as_(client, "chofer").get("/api/permisos").status_code == 403
    # Técnico: cualquiera.
    assert (
        as_(client, "tec").put("/api/permisos/omnibus/responsable", json=body, headers=ORIGIN).status_code
        == 200
    )
    # Lista: el responsable solo ve el chofer de su empresa.
    filas = as_(client, "resp").get("/api/permisos").json()
    assert [(f["empresa_id"], f["rol"]) for f in filas] == [("tec-laguna", "chofer")]
    assert filas[0]["personalizado"] and filas[0]["widgets"] == ["alertas", "historico"]
    assert len(as_(client, "tec").get("/api/permisos").json()) == 4


def test_permiso_otorgado_se_aplica_al_usuario(client):
    as_(client, "resp").put(
        "/api/permisos/tec-laguna/chofer", json={"widgets": ["historico"], "exportar": True}, headers=ORIGIN
    )
    assert as_(client, "chofer").get("/api/auth/me").json()["permisos"] == {
        "widgets": ["historico"],
        "exportar": True,
    }


def test_permisos_por_cuenta_heredan_y_pueden_restablecerse(client, store):
    responsable = as_(client, "resp")
    cuentas = responsable.get("/api/permisos/cuentas").json()
    assert [c["cuenta_id"] for c in cuentas] == ["chofer"]
    assert cuentas[0]["nombre"] == "Chofer de prueba"
    assert cuentas[0]["widgets"] == ["alertas", "cobertura"]
    assert not cuentas[0]["personalizado"]

    response = responsable.put(
        "/api/permisos/cuentas/chofer/paneles",
        json={"widgets": ["alertas"], "exportar": False},
        headers=ORIGIN,
    )
    assert response.status_code == 200
    assert as_(client, "chofer").get("/api/auth/me").json()["permisos"] == {
        "widgets": ["alertas"], "exportar": False,
    }

    restored = as_(client, "resp").post("/api/permisos/cuentas/chofer/restablecer", headers=ORIGIN)
    assert restored.status_code == 200
    assert restored.json()["personalizado"] is False
    assert as_(client, "chofer").get("/api/auth/me").json()["permisos"] == {
        "widgets": ["alertas", "cobertura"], "exportar": False,
    }
    assert len(store["historial"]) == 2


def test_permisos_por_cuenta_respetan_empresa_y_limites_del_rol(client):
    body = {"widgets": ["historico"], "exportar": False}
    assert as_(client, "resp").put(
        "/api/permisos/cuentas/omni/paneles", json=body, headers=ORIGIN
    ).status_code == 403
    assert as_(client, "resp").put(
        "/api/permisos/cuentas/no-existe/paneles", json=body, headers=ORIGIN
    ).status_code == 404
    assert as_(client, "tec").put(
        "/api/permisos/cuentas/chofer/paneles", json=body, headers=ORIGIN
    ).status_code == 422
    assert as_(client, "tec").put(
        "/api/permisos/cuentas/chofer/paneles",
        json={"widgets": ["alertas"], "exportar": True},
        headers=ORIGIN,
    ).status_code == 422
    assert as_(client, "tec").get("/api/permisos/cuentas").status_code == 200
    assert as_(client, "chofer").get("/api/permisos/cuentas").status_code == 403


@pytest.mark.parametrize(
    "body",
    [
        {"widgets": ["ciberseguridad"], "exportar": False},  # nunca otorgable
        {"widgets": ["kpis"], "exportar": False},  # el chofer no tiene vista de flota
        {"widgets": ["alertas"], "exportar": False, "x": 1},  # campo extra
        {"widgets": ["alertas"] * 40, "exportar": False},  # demasiados
    ],
)
def test_permisos_invalidos(client, body):
    assert (
        as_(client, "tec").put("/api/permisos/tec-laguna/chofer", json=body, headers=ORIGIN).status_code
        == 422
    )


def test_permisos_requieren_origen(client):
    body = {"widgets": [], "exportar": False}
    r = as_(client, "tec").put(
        "/api/permisos/tec-laguna/chofer", json=body, headers={"origin": "https://evil.example"}
    )
    assert r.status_code == 403
    assert as_(client, "tec").put("/api/permisos/nope/chofer", json=body, headers=ORIGIN).status_code == 404


def test_historico_bloqueado_sin_permiso(client):
    url = "/api/buses/VOLVO-9800-01/resumen"
    assert as_(client, "chofer").get(url).status_code == 200  # cobertura por defecto
    as_(client, "tec").put(
        "/api/permisos/tec-laguna/chofer", json={"widgets": ["alertas"], "exportar": False}, headers=ORIGIN
    )
    assert as_(client, "chofer").get(url).status_code == 403
    assert as_(client, "tec").get(url).status_code == 200


def test_efectivos_filtra_widgets_no_otorgables(store):
    store["permisos"][("tec-laguna", "chofer")] = {
        "widgets": ["alertas", "kpis", "ciberseguridad"],
        "exportar": False,
    }
    p = Principal("c", "c", "chofer", frozenset({"VOLVO-9800-01"}), (TEC,))
    import asyncio

    assert asyncio.run(permisos.efectivos(object(), p)).widgets == {"alertas"}


# ---------------------------------------------------------------- Empresas compartidas


def test_empresa_editable_solo_por_tecnico_y_se_difunde(client):
    cambio = {"nombre": "  Gatos   Negros ", "abrev": "gn", "color": "violeta"}
    assert (
        as_(client, "resp").patch("/api/empresas/tec-laguna", json=cambio, headers=ORIGIN).status_code == 403
    )
    r = as_(client, "tec").patch("/api/empresas/tec-laguna", json=cambio, headers=ORIGIN)
    assert r.status_code == 200
    assert (r.json()["nombre"], r.json()["abrev"], r.json()["color"]) == ("Gatos Negros", "GN", "violeta")
    assert app.state.ws.sent[-1].type == "empresa"
    # Todos lo ven (el responsable de esa empresa también), con el nombre oficial aparte.
    [e] = as_(client, "resp").get("/api/empresas").json()
    assert (e["nombre"], e["nombre_oficial"], e["actualizado_por"]) == ("Gatos Negros", "Tec Laguna", "tec")
    # null = volver al valor por defecto; omitido = sin cambio.
    r = as_(client, "tec").patch("/api/empresas/tec-laguna", json={"nombre": None}, headers=ORIGIN).json()
    assert r["nombre"] is None and r["color"] == "violeta"


@pytest.mark.parametrize(
    "cambio", [{"color": "rojo"}, {"abrev": "DEMASIADO"}, {"nombre": "x" * 41}, {}, {"nombre": "a\u0007"}]
)
def test_empresa_cambios_invalidos(client, cambio):
    assert (
        as_(client, "tec").patch("/api/empresas/tec-laguna", json=cambio, headers=ORIGIN).status_code == 422
    )
