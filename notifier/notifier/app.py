"""Servicio de envío de notificaciones push (Web Push + VAPID).

Es el único componente con salida a internet para notificaciones. Solo lo alcanza el backend
(red_notificaciones, interna); no tiene puertos publicados ni acceso a la base de datos.

  GET  /health          → vivo.
  GET  /clave-publica   → clave pública VAPID (la usa el navegador para suscribirse).
  POST /enviar          → cifra (aes128gcm) y entrega una notificación a una suscripción.
                          202 entregada · 410 suscripción vencida (borrarla) · 422/502 error.
  GET  /correo          → si el envío de correo está configurado.
  POST /correo          → envía un correo por SMTP (STARTTLS): texto, y si viene `html` también la versión con
                          la marca (multipart/alternative, logo incrustado como cid:logo); CSV adjuntos
                          opcionales (reportes).
                          503 si no hay SMTP configurado.

Correo (opcional, apagado por defecto): NOTIFIER_SMTP_HOST, NOTIFIER_SMTP_PORT (587), NOTIFIER_SMTP_USER,
NOTIFIER_SMTP_FROM y la contraseña en el archivo NOTIFIER_SMTP_PASSWORD_FILE (secrets/notifier/smtp_password).

La clave privada VAPID se genera la primera vez y se guarda en NOTIFIER_DATA_DIR (volumen propio). Si
cambia, todas las suscripciones dejan de funcionar: no borrar ese volumen.
"""

import asyncio
import base64
import json
import logging
import os
import re
import smtplib
import ssl
from contextlib import asynccontextmanager
from email.message import EmailMessage
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from py_vapid import Vapid02
from pydantic import BaseModel, ConfigDict, Field
from pywebpush import WebPushException, webpush

logger = logging.getLogger("notifier")

DATA_DIR = Path(os.environ.get("NOTIFIER_DATA_DIR", "/srv/data"))
# Contacto del emisor (claim "sub" de VAPID). Safari/Apple exige un mailto: o https: real.
VAPID_SUB = os.environ.get("NOTIFIER_VAPID_SUB", "mailto:notificaciones@example.com")
PUSH_HOSTS = (
    "fcm.googleapis.com",                 # Chrome, Edge, Android
    "updates.push.services.mozilla.com",  # Firefox
    "push.apple.com",                     # Safari / iOS (web.push.apple.com)
    "notify.windows.com",                 # Edge heredado
)
MAX_DATOS = 2048  # bytes del contenido (los servicios push admiten ~4 KB cifrados)

SMTP_HOST = os.environ.get("NOTIFIER_SMTP_HOST", "")
SMTP_PORT = int(os.environ.get("NOTIFIER_SMTP_PORT", "587") or 587)
SMTP_USER = os.environ.get("NOTIFIER_SMTP_USER", "")
SMTP_FROM = os.environ.get("NOTIFIER_SMTP_FROM", "") or SMTP_USER
SMTP_PASSWORD_FILE = Path(
    os.environ.get("NOTIFIER_SMTP_PASSWORD_FILE", "/run/secrets/notifier/smtp_password"),
)
CORREO_RE = r"^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$"
MAX_ADJUNTO = 2_000_000  # caracteres por CSV adjunto
MAX_HTML = 300_000
LOGO = Path(__file__).with_name("logo.png")  # logo de Linked Buses que usa el HTML (cid:logo)


def endpoint_permitido(endpoint: str) -> bool:
    """Misma lista que el backend (defensa en profundidad contra SSRF)."""
    try:
        url = urlsplit(endpoint)
    except ValueError:
        return False
    if url.scheme != "https" or url.username or url.password or url.port not in (None, 443):
        return False
    host = (url.hostname or "").lower()
    return any(host == h or host.endswith("." + h) for h in PUSH_HOSTS)


def cargar_o_crear_clave(directorio: Path) -> tuple[Vapid02, str]:
    """Devuelve la clave VAPID y su parte pública (punto P-256 sin comprimir, base64url)."""
    archivo = directorio / "vapid_private.pem"
    if not archivo.exists():
        directorio.mkdir(parents=True, exist_ok=True)
        privada = ec.generate_private_key(ec.SECP256R1())
        pem = privada.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption(),
        )
        fd = os.open(archivo, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "wb") as f:
            f.write(pem)
        logger.info("Clave VAPID generada en %s", archivo)
    vapid = Vapid02.from_file(str(archivo))
    publica = vapid.public_key.public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint,
    )
    return vapid, base64.urlsafe_b64encode(publica).rstrip(b"=").decode()


class Claves(BaseModel):
    model_config = ConfigDict(extra="forbid")
    p256dh: str = Field(min_length=1, max_length=256)
    auth: str = Field(min_length=1, max_length=256)


class Suscripcion(BaseModel):
    model_config = ConfigDict(extra="forbid")
    endpoint: str = Field(min_length=1, max_length=1024)
    keys: Claves


def smtp_password() -> str | None:
    try:
        return SMTP_PASSWORD_FILE.read_text(encoding="utf-8").strip() or None
    except OSError:
        return None


def smtp_configurado() -> bool:
    return bool(SMTP_HOST and SMTP_USER and SMTP_FROM and smtp_password())


class Adjunto(BaseModel):
    """Solo CSV con nombre simple: el contenido es texto generado por el backend (reportes)."""
    model_config = ConfigDict(extra="forbid")
    nombre: str = Field(pattern=r"^[A-Za-z0-9._\-]{1,80}\.csv$")
    contenido: str = Field(max_length=MAX_ADJUNTO)


class Correo(BaseModel):
    model_config = ConfigDict(extra="forbid")
    para: list[str] = Field(min_length=1, max_length=10)
    asunto: str = Field(min_length=1, max_length=200)
    texto: str = Field(min_length=1, max_length=20_000)
    # HTML generado por el backend (app/notifications/correo_html.py), con el texto ya escapado.
    html: str | None = Field(default=None, max_length=MAX_HTML)
    adjuntos: list[Adjunto] = Field(default_factory=list, max_length=5)


def _enviar_correo(c: Correo) -> None:
    msg = EmailMessage()
    msg["From"] = SMTP_FROM
    msg["To"] = ", ".join(c.para)
    msg["Subject"] = " ".join(c.asunto.split())  # sin saltos de línea: evita inyección de cabeceras
    msg.set_content(c.texto)
    if c.html:
        msg.add_alternative(c.html, subtype="html")
        if "cid:logo" in c.html and LOGO.is_file():
            # El logo va dentro del correo: se ve aunque el cliente bloquee imágenes remotas.
            msg.get_payload()[1].add_related(  # type: ignore[index, union-attr]
                LOGO.read_bytes(), maintype="image", subtype="png", cid="<logo>", filename="logo.png",
            )
    for a in c.adjuntos:
        # utf-8-sig: Excel reconoce los acentos.
        msg.add_attachment(a.contenido.encode("utf-8-sig"), maintype="text", subtype="csv", filename=a.nombre)
    with smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=15) as smtp:
        smtp.starttls(context=ssl.create_default_context())
        smtp.login(SMTP_USER, smtp_password() or "")
        smtp.send_message(msg)


class Envio(BaseModel):
    model_config = ConfigDict(extra="forbid")
    suscripcion: Suscripcion
    datos: dict[str, object]
    ttl: int = Field(default=600, ge=0, le=86400)
    urgencia: Literal["very-low", "low", "normal", "high"] = "normal"


@asynccontextmanager
async def lifespan(app: FastAPI):  # type: ignore[no-untyped-def]
    logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"),
                        format="%(asctime)s %(levelname)s %(name)s %(message)s")
    app.state.vapid, app.state.clave_publica = cargar_o_crear_clave(DATA_DIR)
    yield


app = FastAPI(title="Notificador push", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/clave-publica")
async def clave_publica() -> dict[str, str]:
    return {"clave": app.state.clave_publica}


@app.post("/enviar", status_code=202)
async def enviar(envio: Envio) -> Response:
    if not endpoint_permitido(envio.suscripcion.endpoint):
        raise HTTPException(status_code=422, detail="Servicio push no permitido")
    datos = json.dumps(envio.datos, ensure_ascii=False)
    if len(datos.encode()) > MAX_DATOS:
        raise HTTPException(status_code=422, detail="Contenido demasiado grande")
    origen = urlsplit(envio.suscripcion.endpoint)
    claims = {"sub": VAPID_SUB, "aud": f"{origen.scheme}://{origen.netloc}"}
    try:
        await asyncio.to_thread(
            webpush,
            subscription_info=envio.suscripcion.model_dump(),
            data=datos,
            vapid_private_key=app.state.vapid,
            vapid_claims=claims,
            ttl=envio.ttl,
            headers={"Urgency": envio.urgencia},
            timeout=10,
        )
    except WebPushException as exc:
        estado = exc.response.status_code if exc.response is not None else None
        if estado in (404, 410):
            return Response(status_code=410)
        # Solo el host y el código: el endpoint completo identifica al navegador.
        logger.warning("Envío push rechazado por %s (HTTP %s)", origen.hostname, estado)
        raise HTTPException(status_code=502, detail="El servicio push rechazó el envío") from exc
    except Exception as exc:  # red, DNS, TLS
        logger.warning("No se pudo contactar a %s (%s)", origen.hostname, type(exc).__name__)
        raise HTTPException(status_code=502, detail="Servicio push no disponible") from exc
    return Response(status_code=202)


@app.get("/correo")
async def correo_estado() -> dict[str, bool]:
    return {"configurado": smtp_configurado()}


@app.post("/correo", status_code=202)
async def correo(c: Correo) -> Response:
    if not smtp_configurado():
        raise HTTPException(status_code=503, detail="Correo no configurado")
    if not all(re.fullmatch(CORREO_RE, d) for d in c.para):
        raise HTTPException(status_code=422, detail="Destinatario inválido")
    try:
        await asyncio.to_thread(_enviar_correo, c)
    except (smtplib.SMTPException, OSError) as exc:
        # Sin el detalle del servidor SMTP: puede incluir el usuario.
        logger.warning("No se pudo enviar el correo (%s)", type(exc).__name__)
        raise HTTPException(status_code=502, detail="El servidor de correo rechazó el envío") from exc
    logger.info("Correo enviado a %d destinatario(s)", len(c.para))
    return Response(status_code=202)
