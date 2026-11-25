"""Despacho de notificaciones push.

El consumidor MQTT solo encola la alerta (no espera a la red): una tarea en segundo plano decide los
destinatarios y pide el envío al servicio `notifier`, el único con salida a internet. El backend no
guarda la clave privada VAPID ni habla con los servicios push.

Destinatarios de una alerta: suscripciones cuyo rol la recibe (policy.POLITICA) y cuyo alcance actual
(assignments.json, el mismo que limita el WebSocket) incluye la unidad.
"""

import asyncio
import logging

import asyncpg
import httpx

from app.contracts import AlertEvent
from app.db import push
from app.db.pool import Database
from app.notifications import policy
from app.security.auth import AuthService

logger = logging.getLogger(__name__)

URGENCIA = {"critica": "high", "advertencia": "normal", "info": "low"}
TTL_S = {"critica": 3600, "advertencia": 1800, "info": 600}
COLA_MAX = 500


class NotifierNoDisponible(Exception):
    pass


class Despachador:
    def __init__(self, db: Database | None, auth: AuthService, notifier_url: str,
                 cliente: httpx.AsyncClient | None = None, correos: list[str] | None = None) -> None:
        self.db = db
        self.auth = auth
        self.url = notifier_url.rstrip("/")
        self.correos = correos or []
        self.cliente = cliente or httpx.AsyncClient(timeout=10.0)
        self.cola: asyncio.Queue[AlertEvent] = asyncio.Queue(maxsize=COLA_MAX)
        self.enfriamiento = policy.Enfriamiento()
        self._clave_publica: str | None = None

    # ------------------------------------------------------------ entrada (desde el consumidor MQTT)
    def encolar(self, alert: AlertEvent) -> None:
        por_correo = bool(self.correos) and alert.severidad in policy.CORREO_SEVERIDADES
        if not por_correo and not any(policy.recibe(rol, alert.severidad) for rol in policy.POLITICA):
            return
        try:
            self.cola.put_nowait(alert)
        except asyncio.QueueFull:
            logger.warning("Cola de notificaciones llena; se descarta %s/%s", alert.bus_id, alert.tipo)

    async def correr(self) -> None:
        while True:
            alert = await self.cola.get()
            try:
                await self.notificar(alert)
            except Exception:  # una alerta problemática no debe detener el despacho
                logger.exception("Fallo al notificar %s/%s", alert.bus_id, alert.tipo)
            finally:
                self.cola.task_done()

    # ------------------------------------------------------------ lógica
    def alcance(self, s: push.Suscripcion) -> set[str]:
        if s.rol not in policy.POLITICA:
            return set()
        return {bus for e in self.auth.assignments.scope(s.sujeto, s.rol) for bus in e.buses}  # type: ignore[arg-type]

    def destinatarios(self, alert: AlertEvent, subs: list[push.Suscripcion]) -> list[push.Suscripcion]:
        return [
            s for s in subs
            if policy.recibe(s.rol, alert.severidad) and alert.bus_id in self.alcance(s)  # type: ignore[arg-type]
        ]

    async def notificar(self, alert: AlertEvent) -> int:
        """Avisos del navegador (y correo si es crítica). Devuelve cuántos navegadores recibieron el aviso."""
        if not self.enfriamiento.permitir(alert.bus_id, alert.tipo):
            return 0
        if self.correos and alert.severidad in policy.CORREO_SEVERIDADES:
            s = self.auth.settings
            await self.enviar_correo(policy.correo(alert, s.public_origin, s.zona_horaria))
        if self.db is None:
            return 0
        try:
            subs = await push.todas(self.db)
        except (OSError, asyncpg.PostgresError) as exc:
            logger.error("No se pudieron leer las suscripciones push (%s)", type(exc).__name__)
            return 0
        datos = policy.payload(alert)
        enviadas = 0
        for s in self.destinatarios(alert, subs):
            if await self.enviar(s, datos, alert.severidad):
                enviadas += 1
        if enviadas:
            logger.info("Notificación %s/%s enviada a %d navegador(es)", alert.bus_id, alert.tipo, enviadas)
        return enviadas

    async def probar(self, sujeto: str) -> int:
        """Notificación de prueba a los navegadores del propio usuario."""
        if self.db is None:
            raise NotifierNoDisponible
        datos = {
            "title": "Notificaciones activadas",
            "body": "Así te avisaremos cuando una unidad necesite atención.",
            "tag": "prueba",
            "severidad": "info",
            "url": "/",
        }
        enviadas = 0
        for s in await push.de_usuario(self.db, sujeto):
            if await self.enviar(s, datos, "info"):
                enviadas += 1
        return enviadas

    async def correo_prueba(self) -> int:
        """Correo de prueba a la lista del servidor. NotifierNoDisponible si el correo no está configurado."""
        if not self.correos:
            raise NotifierNoDisponible
        ok = await self.enviar_correo({
            "asunto": "Prueba · avisos por correo de Telemática de carrocería",
            "texto": (
                "Este es un correo de prueba.\n\n"
                "Así te avisaremos cuando una unidad tenga una alerta crítica "
                "(por ejemplo, salida de emergencia abierta o extintor sin presión).\n\n"
                f"Dashboard: {self.auth.settings.public_origin}/\n\n"
                "— Telemática de carrocería. Aviso automático; no respondas a este correo."
            ),
        }, lanzar=True)
        return len(self.correos) if ok else 0

    async def correo_disponible(self) -> bool:
        if not self.correos:
            return False
        try:
            r = await self.cliente.get(f"{self.url}/correo")
            return r.status_code == 200 and bool(r.json().get("configurado"))
        except (httpx.HTTPError, ValueError):
            return False

    # ------------------------------------------------------------ notifier
    async def enviar_correo(self, contenido: dict[str, object], lanzar: bool = False) -> bool:
        try:
            r = await self.cliente.post(f"{self.url}/correo", json={"para": self.correos, **contenido})
        except httpx.HTTPError as exc:
            logger.error("Notifier no disponible para correo (%s)", type(exc).__name__)
            if lanzar:
                raise NotifierNoDisponible from exc
            return False
        if r.status_code == 503 and lanzar:
            raise NotifierNoDisponible
        if r.status_code != 202:
            logger.warning("No se pudo enviar el correo de alerta (HTTP %d)", r.status_code)
            return False
        return True

    async def enviar(self, s: push.Suscripcion, datos: dict[str, object], severidad: str) -> bool:
        cuerpo = {
            "suscripcion": {"endpoint": s.endpoint, "keys": {"p256dh": s.p256dh, "auth": s.auth}},
            "datos": datos,
            "ttl": TTL_S.get(severidad, 600),
            "urgencia": URGENCIA.get(severidad, "normal"),
        }
        try:
            r = await self.cliente.post(f"{self.url}/enviar", json=cuerpo)
        except httpx.HTTPError as exc:
            logger.error("Notifier no disponible (%s)", type(exc).__name__)
            return False
        if r.status_code == 410:  # el navegador revocó la suscripción
            if self.db is not None:
                try:
                    await push.borrar_endpoint(self.db, s.endpoint)
                except (OSError, asyncpg.PostgresError):
                    logger.warning("No se pudo borrar una suscripción vencida")
            return False
        if r.status_code != 202:
            logger.warning("Notifier rechazó el envío (HTTP %d)", r.status_code)
            return False
        return True

    async def clave_publica(self) -> str:
        if self._clave_publica is None:
            try:
                r = await self.cliente.get(f"{self.url}/clave-publica")
                r.raise_for_status()
                clave = r.json().get("clave")
            except (httpx.HTTPError, ValueError) as exc:
                raise NotifierNoDisponible from exc
            if not isinstance(clave, str) or not clave:
                raise NotifierNoDisponible
            self._clave_publica = clave
        return self._clave_publica

    async def cerrar(self) -> None:
        await self.cliente.aclose()
