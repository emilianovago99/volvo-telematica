import base64

import pytest
from fastapi.testclient import TestClient
from pywebpush import WebPushException

from notifier import app as mod

SUS = {"endpoint": "https://fcm.googleapis.com/fcm/send/abc", "keys": {"p256dh": "BAAA", "auth": "xyz"}}


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(mod, "DATA_DIR", tmp_path)
    with TestClient(mod.app) as c:
        yield c


def test_clave_se_genera_una_vez_y_es_un_punto_p256(tmp_path):
    _, publica = mod.cargar_o_crear_clave(tmp_path)
    crudo = base64.urlsafe_b64decode(publica + "=" * (-len(publica) % 4))
    assert len(crudo) == 65 and crudo[0] == 4  # punto sin comprimir
    assert (tmp_path / "vapid_private.pem").stat().st_mode & 0o777 == 0o600
    _, otra = mod.cargar_o_crear_clave(tmp_path)
    assert otra == publica  # no se regenera: las suscripciones seguirían siendo válidas


@pytest.mark.parametrize(
    ("endpoint", "ok"),
    [
        ("https://fcm.googleapis.com/fcm/send/x", True),
        ("https://updates.push.services.mozilla.com/wpush/v2/x", True),
        ("https://web.push.apple.com/x", True),
        ("https://wns2-bl2p.notify.windows.com/w/?token=x", True),
        ("http://fcm.googleapis.com/x", False),
        ("https://fcm.googleapis.com.evil.example/x", False),
        ("https://evil.example/?h=fcm.googleapis.com", False),
        ("https://user:pw@fcm.googleapis.com/x", False),
        ("https://fcm.googleapis.com:8443/x", False),
        ("https://169.254.169.254/latest/meta-data", False),
    ],
)
def test_endpoint_permitido(endpoint, ok):
    assert mod.endpoint_permitido(endpoint) is ok


def test_enviar_entrega_con_vapid_y_urgencia(client, monkeypatch):
    llamadas = []
    monkeypatch.setattr(mod, "webpush", lambda **kw: llamadas.append(kw))
    cuerpo = {"suscripcion": SUS, "datos": {"title": "t"}, "ttl": 60, "urgencia": "high"}
    r = client.post("/enviar", json=cuerpo)
    assert r.status_code == 202
    kw = llamadas[0]
    assert kw["headers"] == {"Urgency": "high"} and kw["ttl"] == 60
    assert kw["vapid_claims"]["aud"] == "https://fcm.googleapis.com"


def test_enviar_rechaza_endpoint_desconocido(client, monkeypatch):
    monkeypatch.setattr(mod, "webpush", lambda **kw: pytest.fail("no debe enviar"))
    sus = {**SUS, "endpoint": "https://intranet.local/admin"}
    assert client.post("/enviar", json={"suscripcion": sus, "datos": {}}).status_code == 422


@pytest.mark.parametrize(("estado", "esperado"), [(410, 410), (404, 410), (429, 502), (500, 502)])
def test_enviar_traduce_respuesta_del_servicio_push(client, monkeypatch, estado, esperado):
    class R:
        status_code = estado

    def falla(**kw):
        raise WebPushException("x", response=R())

    monkeypatch.setattr(mod, "webpush", falla)
    assert client.post("/enviar", json={"suscripcion": SUS, "datos": {}}).status_code == esperado


def test_clave_publica(client):
    assert client.get("/clave-publica").json()["clave"]


# ------------------------------------------------------------------ correo
class SMTPFalso:
    enviados: list = []
    falla: Exception | None = None

    def __init__(self, host, port, timeout):
        self.host, self.port = host, port
        self.pasos = []

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def starttls(self, context):
        self.pasos.append("starttls")

    def login(self, user, password):
        self.pasos.append(("login", user, password))

    def send_message(self, msg):
        if SMTPFalso.falla:
            raise SMTPFalso.falla
        SMTPFalso.enviados.append((self.host, self.port, self.pasos, msg))


@pytest.fixture
def smtp(tmp_path, monkeypatch):
    clave = tmp_path / "smtp_password"
    clave.write_text("app-password\n")
    config = [
        ("SMTP_HOST", "smtp.gmail.com"), ("SMTP_PORT", 587), ("SMTP_USER", "flota@gmail.com"),
        ("SMTP_FROM", "flota@gmail.com"), ("SMTP_PASSWORD_FILE", clave),
    ]
    for nombre, valor in config:
        monkeypatch.setattr(mod, nombre, valor)
    SMTPFalso.enviados, SMTPFalso.falla = [], None
    monkeypatch.setattr(mod.smtplib, "SMTP", SMTPFalso)
    return SMTPFalso


CORREO = {
    "para": ["alguien@example.com"], "asunto": "Alerta crítica · VOLVO-9800-01", "texto": "Salida abierta",
}


def test_correo_apagado_sin_configuracion(client, monkeypatch, tmp_path):
    monkeypatch.setattr(mod, "SMTP_PASSWORD_FILE", tmp_path / "no-existe")
    assert client.get("/correo").json() == {"configurado": False}
    assert client.post("/correo", json=CORREO).status_code == 503


def test_correo_se_envia_con_starttls(client, smtp):
    assert client.get("/correo").json() == {"configurado": True}
    assert client.post("/correo", json=CORREO).status_code == 202
    host, port, pasos, msg = smtp.enviados[0]
    assert (host, port) == ("smtp.gmail.com", 587)
    assert pasos == ["starttls", ("login", "flota@gmail.com", "app-password")]
    assert msg["To"] == "alguien@example.com" and msg["Subject"] == CORREO["asunto"]


def test_correo_con_csv_adjunto(client, smtp):
    adjunto_in = {"nombre": "reporte-modelos.csv", "contenido": "modelo,unidades\r\n9800 DD,2"}
    con = {**CORREO, "adjuntos": [adjunto_in]}
    assert client.post("/correo", json=con).status_code == 202
    msg = smtp.enviados[0][3]
    adjunto = next(msg.iter_attachments())
    assert adjunto.get_filename() == "reporte-modelos.csv" and adjunto.get_content_type() == "text/csv"
    assert adjunto.get_payload(decode=True).startswith(b"\xef\xbb\xbfmodelo")  # BOM: Excel lee acentos


def test_correo_html_con_logo_y_csv(client, smtp):
    html = '<html><body><img src="cid:logo"><h1>Emergencia</h1></body></html>'
    adjunto_in = {"nombre": "alertas.csv", "contenido": "a,b"}
    assert client.post("/correo", json={**CORREO, "html": html, "adjuntos": [adjunto_in]}).status_code == 202
    msg = smtp.enviados[0][3]
    tipos = [p.get_content_type() for p in msg.walk()]
    # Texto y HTML como alternativas; el logo va dentro del HTML (related) y el CSV como adjunto.
    assert tipos[:2] == ["multipart/mixed", "multipart/alternative"]
    assert "text/plain" in tipos and "text/html" in tipos and "multipart/related" in tipos
    logo = next(p for p in msg.walk() if p.get_content_type() == "image/png")
    assert logo["Content-ID"] == "<logo>" and logo.get_payload(decode=True).startswith(b"\x89PNG")
    assert [a.get_filename() for a in msg.iter_attachments()] == ["alertas.csv"]


def test_correo_html_demasiado_grande(client, smtp):
    assert client.post("/correo", json={**CORREO, "html": "x" * (mod.MAX_HTML + 1)}).status_code == 422


@pytest.mark.parametrize("nombre", ["../etc/passwd.csv", "reporte.exe", "a b.csv", "x.csv\r\nBcc: y"])
def test_correo_rechaza_adjuntos_peligrosos(client, smtp, nombre):
    con = {**CORREO, "adjuntos": [{"nombre": nombre, "contenido": "x"}]}
    assert client.post("/correo", json=con).status_code == 422
    assert smtp.enviados == []


def test_correo_sin_inyeccion_de_cabeceras(client, smtp):
    malo = {**CORREO, "asunto": "Hola\r\nBcc: espia@example.com"}
    assert client.post("/correo", json=malo).status_code == 202
    msg = smtp.enviados[0][3]
    assert msg["Bcc"] is None and "\n" not in msg["Subject"]


@pytest.mark.parametrize("para", [["no-es-correo"], ["a@b.com\r\nBcc: x@y.com"], []])
def test_correo_rechaza_destinatarios_invalidos(client, smtp, para):
    assert client.post("/correo", json={**CORREO, "para": para}).status_code == 422
    assert smtp.enviados == []


def test_correo_error_smtp(client, smtp):
    smtp.falla = mod.smtplib.SMTPAuthenticationError(535, b"bad credentials")
    assert client.post("/correo", json=CORREO).status_code == 502
