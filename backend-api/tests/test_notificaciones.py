"""Notificaciones: política por rol y categoría, agrupación, ataques, correo (emergencia y posventa),
unidades sin señal, reportes por correo y API de suscripción."""

import asyncio
import json
import time
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.contracts import AlertEvent, SecurityEvent
from app.db import push
from app.main import app
from app.notifications import policy, reportes, senal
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
    ("rol", "tipo", "severidad", "modo"),
    [
        # Responsable: opera la flota.
        ("responsable", "salida_emergencia_abierta", "critica", "inmediato"),
        ("responsable", "extintor_sin_presion", "critica", "inmediato"),
        ("responsable", "ac_temp_alta", "advertencia", "agrupado"),
        ("responsable", "sin_senal", "advertencia", "agrupado"),
        ("responsable", "sin_senal_prolongada", "advertencia", None),
        ("responsable", "vida_util_rojo_ac_temp_c", "critica", "silencioso"),
        ("responsable", "vida_util_ambar_ac_temp_c", "advertencia", None),  # solo correo de posventa
        ("responsable", "cabina_humedad_alta", "info", None),
        # Técnico: solo seguridad (ataques). Las alertas de sensores van en su reporte diario.
        ("tecnico", "salida_emergencia_abierta", "critica", None),
        ("tecnico", "ac_temp_alta", "advertencia", None),
        ("tecnico", "vida_util_rojo_ac_temp_c", "critica", None),
        ("tecnico", "sin_senal", "advertencia", None),
        ("tecnico", "sin_senal_prolongada", "advertencia", None),
        # Chofer: va manejando.
        ("chofer", "salida_emergencia_abierta", "critica", None),
    ],
)
def test_politica_por_rol_y_categoria(rol, tipo, severidad, modo):
    assert policy.modo(rol, alerta(tipo=tipo, severidad=severidad)) == modo


def test_contenido_sin_valores_de_sensores():
    p = policy.payload(alerta(tipo="ac_temp_alta", severidad="advertencia",
                              mensaje="Aire acondicionado alto: 31.4 °C (máx. 28 °C)"))
    assert p["title"] == "Atención · VOLVO-9800-01"
    assert p["severidad"] == "advertencia"
    assert p["body"] == "Aire acondicionado por encima del rango"
    assert not any(c.isdigit() for c in str(p["body"]))
    assert p["tag"] == "VOLVO-9800-01:ac_temp_alta"
    assert p["url"] == "/#tab=unidades&bus=VOLVO-9800-01"  # enlace directo a la unidad
    vida = policy.payload(alerta(tipo="vida_util_rojo_ac_temp_c"))
    assert vida["url"] == "/#tab=mantenimiento&bus=VOLVO-9800-01"
    assert policy.payload(alerta(tipo="tipo_nuevo"))["body"] == policy.ETIQUETA_GENERICA


def test_enfriamiento():
    e = policy.Enfriamiento(segundos=600)
    assert e.permitir("B1", "t", ahora=0)
    assert not e.permitir("B1", "t", ahora=599)
    assert e.permitir("B1", "otro", ahora=10)  # otra alerta de la misma unidad
    assert e.permitir("B2", "t", ahora=10)     # misma alerta en otra unidad
    assert e.permitir("B1", "t", ahora=601)
    # "alta" y "baja" del mismo sensor son la misma familia: un valor que salta de un extremo al otro
    # (sensor movido en una demo) no genera un segundo aviso.
    assert e.permitir("B1", "ac_temp_alta", ahora=1000)
    assert not e.permitir("B1", "ac_temp_baja", ahora=1100)
    assert e.permitir("B1", "wc_nivel_bajo", ahora=1100)
    assert policy.Enfriamiento().segundos == 3600


def test_correo_html_escapa_y_enlaza():
    a = alerta("VOLVO-9800-01", tipo="salida_emergencia_abierta", severidad="critica")
    c = policy.correo(a, "https://telematica.example", "America/Mexico_City")
    assert 'href="https://telematica.example/#tab=unidades&amp;bus=VOLVO-9800-01"' in c["html"]
    assert "cid:logo" in c["html"] and "#b42318" in c["html"]  # logo y color de emergencia
    assert "https://telematica.example/#tab=unidades&bus=VOLVO-9800-01" in c["texto"]
    from app.notifications import correo_html
    h = correo_html.render(titulo="<script>x</script>", datos=[("a", "<b>")])
    assert "<script>x" not in h and "&lt;script&gt;" in h and "&lt;b&gt;" in h


def test_correo_ataques_sin_datos_del_atacante():
    ev = [SecurityEvent(tipo="firma_invalida", severidad="critica", bus_id="<img src=x>" + "A" * 80,
                        ocurrido_en=datetime.now(UTC), detalle={"payload": "<script>"})]
    c = policy.correo_ataques(ev, "https://x", None)
    assert "<script>" not in c["html"] + c["texto"] and "<img src=x" not in c["html"]
    assert "firma inválida" in c["html"] and 'href="https://x/#tab=seguridad"' in c["html"]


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
    assert nombres(alerta("VOLVO-9800-01", severidad="critica")) == ["resp"]
    assert nombres(alerta("VOLVO-9800-03", severidad="critica")) == ["resp-omni"]
    assert nombres(alerta("VOLVO-9800-02", tipo="ac_temp_alta", severidad="advertencia")) == ["resp"]
    assert nombres(alerta(severidad="info", tipo="cabina_humedad_alta")) == []
    assert nombres(alerta("VOLVO-9800-03", tipo="sin_senal_prolongada", severidad="advertencia")) == []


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
    subs = [sus("resp", "responsable", 0), sus("resp", "responsable", 1), sus("tec", "tecnico")]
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
    # Emergencia: solo al responsable (los dos navegadores), no al técnico.
    assert [e["suscripcion"]["endpoint"] for e in enviados] == [subs[0].endpoint, subs[1].endpoint]
    assert enviados[0]["urgencia"] == "high"
    assert enviados[0]["datos"]["body"] == "Salida de emergencia abierta"
    assert enviados[0]["datos"]["title"] == "Emergencia · VOLVO-9800-01"
    assert borradas == [subs[1].endpoint]  # el navegador la revocó (410)
    # Misma alerta otra vez (p. ej. la puerta abre y cierra): no se repite dentro del enfriamiento.
    assert await d.notificar(alerta()) == 0
    assert len(enviados) == 2
    assert await d.clave_publica() == "BPUB"


async def test_notifier_caido_no_rompe_el_despacho(auth, monkeypatch):
    async def todas(db):
        return [sus("resp", "responsable")]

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
    assert as_(client, "chofer").get("/api/notificaciones").json() == {"aplica": False, "recibe": []}
    r = as_(client, "resp").get("/api/notificaciones").json()
    assert r["aplica"] and r["clave_publica"] == "BPUB"
    assert r["recibe"] == policy.DESCRIPCION["responsable"] and r["resumenes"] == ["diario"]
    t = as_(client, "tec").get("/api/notificaciones").json()
    assert t["recibe"] == policy.DESCRIPCION["tecnico"] and t["resumenes"] == ["diario", "confiabilidad"]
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



# ------------------------------------------------------------------ correo (emergencias y posventa)
def test_correo_minimo_sin_valores():
    a = alerta(tipo="extintor_sin_presion", mensaje="Extintor sin presión: reemplazar")
    a = a.model_copy(update={"creada_en": datetime(2026, 11, 24, 18, 5, tzinfo=UTC)})
    c = policy.correo(a, "https://telematica.example", "America/Mexico_City")
    assert c["asunto"] == "Emergencia · VOLVO-9800-01 — Extintor sin presión"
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


async def test_emergencia_va_por_correo_a_su_empresa_una_sola_vez(auth, monkeypatch):
    async def todas(db):
        return []

    monkeypatch.setattr(push, "todas", todas)
    peticiones, cliente = notifier_con_correo()
    d = Despachador(SimpleNamespace(), auth, "http://notifier", cliente, correos=["a@example.com"],
                    correos_empresa={"omnibus": ["jefe@omnibus.example"]})
    await d.notificar(alerta())
    await d.notificar(alerta())  # repetida: enfriamiento
    await d.notificar(alerta(bus="VOLVO-9800-02", tipo="ac_temp_alta", severidad="advertencia"))  # sin correo
    await d.notificar(alerta(bus="VOLVO-9800-03", tipo="extintor_sin_presion"))
    correos = [c for ruta, c in peticiones if ruta == "/correo"]
    # Tec Laguna no tiene lista propia: NO cae a la lista general (es de Volvo, no del responsable).
    assert len(correos) == 1
    assert correos[0]["para"] == ["jefe@omnibus.example"]
    assert correos[0]["asunto"].startswith("Emergencia · VOLVO-9800-03")
    assert "a@example.com" not in json.dumps(peticiones)


async def test_vida_util_correo_de_posventa_y_aviso_silencioso(auth, monkeypatch):
    async def todas(db):
        return [sus("resp", "responsable"), sus("tec", "tecnico")]

    monkeypatch.setattr(push, "todas", todas)
    peticiones, cliente = notifier_con_correo()
    d = Despachador(SimpleNamespace(), auth, "http://notifier", cliente, correos=["volvo@example.com"],
                    correos_empresa={"tec-laguna": ["flota@tec.example"]},
                    contacto_posventa="Centro de servicio de prueba")
    ambar = alerta(tipo="vida_util_ambar_ac_temp_c", severidad="advertencia",
                   mensaje="Temperatura del A/C (DS18B20) al 84 % de su vida útil")
    ambar = ambar.model_copy(update={"valor": 84})
    rojo = alerta(bus="VOLVO-9800-02", tipo="vida_util_rojo_wc_nivel_pct",
                  mensaje="Nivel del sanitario (HC-SR04) al 91 %").model_copy(update={"valor": 91})
    assert await d.notificar(ambar) == 0  # 80 %: solo correo
    assert await d.notificar(rojo) == 1   # 90 %: aviso al responsable, no al técnico
    correos = [c for ruta, c in peticiones if ruta == "/correo"]
    assert [c["asunto"] for c in correos] == [
        "Mantenimiento próximo · VOLVO-9800-01 — sensor de temperatura del A/C",
        "Cambio prioritario · VOLVO-9800-02 — sensor de nivel del sanitario",
    ]
    assert "Centro de servicio de prueba" in correos[1]["texto"]
    assert "Refacción: sensor HC-SR04" in correos[1]["texto"]
    aviso = next(c for ruta, c in peticiones if ruta == "/enviar")
    assert aviso["datos"]["title"] == "Mantenimiento · VOLVO-9800-02"
    assert aviso["datos"]["severidad"] == "info" and aviso["urgencia"] == "low"


# ------------------------------------------------------------------ agrupación y ataques
async def test_operacion_se_agrupa_por_usuario(auth, monkeypatch):
    subs = [sus("resp", "responsable")]

    async def todas(db):
        return subs

    async def de_usuario(db, sujeto):
        return [s for s in subs if s.sujeto == sujeto]

    monkeypatch.setattr(push, "todas", todas)
    monkeypatch.setattr(push, "de_usuario", de_usuario)
    enviados, cliente = notifier_falso([])
    d = Despachador(SimpleNamespace(), auth, "http://notifier", cliente, ventana_s=0.05)
    # El primero sale al instante; los siguientes esperan a la ventana.
    assert await d.notificar(alerta(tipo="ac_temp_alta", severidad="advertencia")) == 1
    assert await d.notificar(alerta(bus="VOLVO-9800-02", tipo="wc_agua_baja", severidad="advertencia")) == 0
    co2 = alerta(bus="VOLVO-9800-02", tipo="cabina_co2_alto", severidad="advertencia")
    assert await d.notificar(co2) == 0
    # La emergencia no espera a la ventana.
    assert await d.notificar(alerta(bus="VOLVO-9800-02", tipo="salida_emergencia_abierta")) == 1
    await asyncio.sleep(0.12)
    titulos = [e["datos"]["title"] for e in enviados]
    assert titulos == ["Atención · VOLVO-9800-01", "Emergencia · VOLVO-9800-02", "1 unidad requiere atención"]
    assert "VOLVO-9800-02: Agua del lavabo baja" in enviados[-1]["datos"]["body"]
    await d.cerrar()


async def test_ataques_primero_al_instante_luego_resumen(auth, monkeypatch):
    async def todas(db):
        return [sus("tec", "tecnico"), sus("resp", "responsable")]

    monkeypatch.setattr(push, "todas", todas)
    enviados, cliente = notifier_falso([])
    d = Despachador(SimpleNamespace(), auth, "http://notifier", cliente, ataques_s=0.05)
    evento = SecurityEvent(tipo="firma_invalida", severidad="critica", bus_id="<script>",
                           ocurrido_en=datetime.now(UTC))
    assert await d.notificar_ataque(evento) == 1  # solo técnicos
    assert await d.notificar_ataque(evento) == 0
    assert await d.notificar_ataque(evento) == 0
    await asyncio.sleep(0.12)
    assert [e["datos"]["title"] for e in enviados] == ["Ataque bloqueado", "Ataques bloqueados"]
    assert "<script>" not in json.dumps(enviados)  # nunca datos del atacante en el aviso
    assert enviados[1]["datos"]["body"].startswith("2 mensajes rechazados")
    await d.cerrar()


# ------------------------------------------------------------------ sin señal
def test_vigilante_sin_senal():
    v = senal.VigilanteSenal()
    t0 = datetime(2026, 11, 25, 12, 0, tzinfo=UTC)
    v.visto("B1", 7, t0)
    assert v.revisar(t0 + timedelta(minutes=14)) == []
    a = v.revisar(t0 + timedelta(minutes=16))
    assert [(x.tipo, x.seq) for x in a] == [("sin_senal", 7)]
    assert v.revisar(t0 + timedelta(minutes=30)) == []  # una vez por corte
    assert v.revisar(t0 + timedelta(minutes=61)) == []  # el técnico lo ve en su reporte diario, no como aviso
    v.visto("B1", 8, t0 + timedelta(minutes=62))  # vuelve la señal: se re-arma
    assert [x.tipo for x in v.revisar(t0 + timedelta(minutes=80))] == ["sin_senal"]
    # Al arrancar, un corte viejo no se vuelve a avisar.
    v2 = senal.VigilanteSenal()
    v2.sembrar("B2", 3, t0, t0 + timedelta(hours=5))
    assert v2.revisar(t0 + timedelta(hours=6)) == []


def test_encolar_critica_con_correo_aunque_nadie_tenga_push(auth):
    d = Despachador(None, auth, "http://notifier", correos=["a@example.com"])
    d.encolar(alerta())
    assert d.cola.qsize() == 1


def test_correo_prueba_solo_tecnico_y_configurado(client):
    d = app.state.notificaciones
    peticiones, d.cliente = notifier_con_correo()
    d.correos = ["a@example.com"]
    assert as_(client, "tec").get("/api/notificaciones").json()["correo_prueba"] is True
    assert as_(client, "resp").get("/api/notificaciones").json()["correo_prueba"] is False
    assert as_(client, "resp").post("/api/notificaciones/correo-prueba", headers=ORIGIN).status_code == 403
    assert as_(client, "tec").post("/api/notificaciones/correo-prueba",
                                   headers={"origin": "https://evil.example"}).status_code == 403
    r = as_(client, "tec").post("/api/notificaciones/correo-prueba", headers=ORIGIN)
    assert r.json() == {"enviados": 1}
    d.correos = []
    assert as_(client, "tec").post("/api/notificaciones/correo-prueba", headers=ORIGIN).status_code == 503


# ------------------------------------------------------------------ reportes por correo
AHORA = datetime(2026, 11, 25, 15, 0, tzinfo=UTC)


def _a(bus, tipo, horas, severidad="advertencia"):
    return AlertEvent(bus_id=bus, seq=1, tipo=tipo, severidad=severidad, mensaje=tipo,
                      creada_en=AHORA - timedelta(hours=horas))


def test_metricas_normalizadas_y_hallazgos():
    modelos = {"B1": "9800-dd", "B2": "9800-dd", "B3": "9800-4x2", "B4": "9800-4x2", "B5": "9800-4x2"}
    alertas = [_a("B1", "ac_temp_alta", 2), _a("B2", "ac_temp_alta", 5), _a("B1", "ac_temp_alta", 30),
               _a("B3", "wc_agua_baja", 3), _a("B1", "sin_senal", 1),  # sin señal no es un componente
               _a("B1", "ac_temp_alta", 24 * 9)]  # semana anterior
    m = reportes.metricas_por_modelo(modelos, alertas, AHORA, 7)
    dd = next(x for x in m if x.modelo == "9800-dd")
    assert m[0] is dd and dd.alertas == 3 and dd.por_unidad_dia == pytest.approx(3 / 2 / 7)
    assert dd.previo == pytest.approx(1 / 2 / 7) and dd.peor == "clima"
    empresa_de = {"B1": "Tec", "B2": "Omni", "B3": "Tec", "B4": "Omni", "B5": "Omni"}
    h = reportes.hallazgos(m, empresa_de, [{"estado": "rojo"}], sin_senal=1, bloqueados=0, dias=7)
    assert any("9800 DD: aire acondicionado con alertas en 2 de 2 unidades (100 %)" in x
               and "todos los clientes" in x for x in h)
    assert any("más alertas por unidad" in x for x in h)
    assert any(x.startswith("Vida útil: 1 sensor al 90 %") for x in h)


def test_csv_escapa_formulas():
    assert reportes.csv([["=1+1", "ok"]]) == '"\'=1+1","ok"'


@pytest.fixture
def datos_falsos(monkeypatch):
    from app.db import repository

    async def list_buses(db, buses):
        def ultima(b):
            return AHORA - timedelta(minutes=90 if b == "VOLVO-9800-02" else 2)
        return [{"bus_id": b, "modelo": "9800-dd", "ultima": ultima(b)} for b in buses]

    async def recent_alerts(db, buses, desde, limite):
        filas = [_a("VOLVO-9800-01", "salida_emergencia_abierta", 1, "critica"),
                 _a("VOLVO-9800-01", "ac_temp_alta", 2)]
        return [{**a.model_dump()} for a in filas if a.bus_id in buses]

    async def vida_util(db, buses):
        return [{"id": 1, "bus_id": "VOLVO-9800-01", "sensor": "ac_temp_c", "modelo": "DS18B20",
                 "unidad": "horas", "vida_nominal": 25_000, "uso_inicial": 22_650, "uso_medido": 0,
                 "dias_ventana": 7, "uso_ventana": 168, "instalado_en": AHORA, "avisos": []}]

    async def security_stats(db, desde):
        return {"aceptados": 1000, "bloqueados": 4}

    async def recent_security_events(db, desde, limite):
        return [{"tipo": "firma_invalida"}] * 3 + [{"tipo": "replay_seq"}]

    for nombre, f in [("list_buses", list_buses), ("recent_alerts", recent_alerts), ("vida_util", vida_util),
                      ("security_stats", security_stats), ("recent_security_events", recent_security_events)]:
        monkeypatch.setattr(repository, nombre, f)


async def test_resumen_diario_responsable(datos_falsos):
    r = await reportes.resumen_diario(object(), TEC, "https://x", "America/Mexico_City", "Posventa demo",
                                      ahora=AHORA)
    assert "Resumen diario · Tec Laguna" in r.texto
    assert "sin señal: 1 (VOLVO-9800-02)" in r.texto
    assert "emergencias: 1" in r.texto
    assert "CAMBIAR YA · VOLVO-9800-01 · sensor de temperatura del A/C (DS18B20) al 91 %" in r.texto
    assert "Contacto de posventa: Posventa demo" in r.texto
    assert r.adjuntos[0]["nombre"] == "alertas-24h-tec-laguna.csv"
    assert "salida_emergencia_abierta" in r.adjuntos[0]["contenido"]


async def test_reporte_tecnico_diario(datos_falsos, auth):
    r = await reportes.reporte_tecnico(
        object(), auth, "https://x", "America/Mexico_City", ahora=AHORA, dias=7
    )
    assert "CONFIABILIDAD POR MODELO" in r.texto and "9800 DD: 3 unidades" in r.texto
    assert "sensores (vida útil)" not in r.texto  # el desgaste no cuenta como falla del modelo
    assert "mensajes rechazados: 4" in r.texto and "firma inválida: 3" in r.texto
    assert "Temperatura del A/C (DS18B20): 1 instalado ·" in r.texto
    nombres = [a["nombre"].split("-2")[0] for a in r.adjuntos]
    assert nombres == ["reporte-modelos", "plan-reemplazos", "alertas-7d"]
    assert r.html and "Linked" in r.html and 'href="https://x/#tab=componentes"' in r.html
    d = await reportes.reporte_tecnico(object(), auth, "https://x", "America/Mexico_City", ahora=AHORA)
    assert d.texto.startswith("Reporte diario de confiabilidad") and "últimas 24 h" in d.texto
    assert d.adjuntos[2]["nombre"].startswith("alertas-24h") and "semana" not in d.texto


def test_api_resumen_permisos_y_envio(client, datos_falsos):
    r = as_(client, "resp").get("/api/notificaciones/resumen?tipo=diario")
    assert r.status_code == 200 and r.json()["asunto"].startswith("Resumen diario · Tec Laguna")
    assert as_(client, "resp").get("/api/notificaciones/resumen?tipo=confiabilidad").status_code == 403
    assert as_(client, "resp").get("/api/notificaciones/resumen?empresa=omnibus").status_code == 404  # ajena
    assert as_(client, "tec").get("/api/notificaciones/resumen?tipo=confiabilidad").status_code == 200
    assert as_(client, "chofer").get("/api/notificaciones/resumen").status_code == 403
    # Enviar: sin destinatarios → 503; con correo configurado → a la lista de la empresa.
    assert as_(client, "resp").post("/api/notificaciones/resumen", json={"tipo": "diario"},
                                    headers=ORIGIN).status_code == 503
    d = app.state.notificaciones
    peticiones, d.cliente = notifier_con_correo()
    d.correos_empresa = {"tec-laguna": ["jefe@tec.example"]}
    r = as_(client, "resp").post("/api/notificaciones/resumen", json={"tipo": "diario"}, headers=ORIGIN)
    assert r.json() == {"enviados": 1}
    correo = next(c for ruta, c in peticiones if ruta == "/correo" and c)
    assert correo["para"] == ["jefe@tec.example"] and correo["adjuntos"][0]["nombre"].endswith(".csv")
    assert as_(client, "resp").post("/api/notificaciones/resumen", json={"tipo": "diario"},
                                    headers={"origin": "https://evil.example"}).status_code == 403
