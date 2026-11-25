"""Despacho de notificaciones: avisos del navegador (Web Push) y correos.

El consumidor MQTT solo encola (no espera a la red): una tarea en segundo plano decide los destinatarios y
pide el envío al servicio `notifier`, el único con salida a internet. El backend no guarda la clave privada
VAPID ni habla con los servicios push ni con el servidor de correo.

Qué recibe cada quien lo decide policy.py (por rol y categoría):
  - Destinatarios del aviso: suscripciones cuyo rol lo recibe y cuyo alcance actual (assignments.json, el
    mismo que limita el WebSocket) incluye la unidad.
  - Avisos "agrupados": el primero sale al instante y lo que llegue en los siguientes VENTANA_S se junta en un
    solo aviso, por usuario.
  - Ataques (eventos de seguridad): el primero al instante a los técnicos; después, un resumen cada ATAQUES_S.
    Por correo a los técnicos (APP_CORREO_TECNICOS): el primero y luego un resumen cada ATAQUES_CORREO_S.
  - Correo: emergencias y posventa a la empresa de la unidad (APP_CORREO_EMPRESAS, o la lista general).
  - Enfriamiento (APP_NOTIF_ENFRIAMIENTO_S): la misma alerta de una unidad no se repite antes de ese tiempo.
"""

import asyncio
import logging
from collections.abc import Awaitable, Callable
from typing import Any

import asyncpg
import httpx

from app.contracts import AlertEvent, SecurityEvent
from app.db import push
from app.db.pool import Database
from app.notifications import correo_html, policy
from app.security.auth import AuthService

logger = logging.getLogger(__name__)

COLA_MAX = 500


class NotifierNoDisponible(Exception):
    pass


class Despachador:
    def __init__(
        self,
        db: Database | None,
        auth: AuthService,
        notifier_url: str,
        cliente: httpx.AsyncClient | None = None,
        correos: list[str] | None = None,
        correos_empresa: dict[str, list[str]] | None = None,
        contacto_posventa: str = "tu distribuidor autorizado de Volvo Buses",
        ventana_s: float = policy.VENTANA_S,
        ataques_s: float = policy.ATAQUES_S,
        correos_tecnicos: list[str] | None = None,
        enfriamiento_s: float = policy.COOLDOWN_S,
        ataques_correo_s: float = policy.ATAQUES_CORREO_S,
    ) -> None:
        self.db = db
        self.auth = auth
        self.url = notifier_url.rstrip("/")
        self.correos = correos or []
        self.correos_empresa = correos_empresa or {}
        self.contacto_posventa = contacto_posventa
        self.ventana_s = ventana_s
        self.ataques_s = ataques_s
        self.correos_tecnicos = correos_tecnicos or []
        self.ataques_correo_s = ataques_correo_s
        self.cliente = cliente or httpx.AsyncClient(timeout=15.0)
        self.cola: asyncio.Queue[AlertEvent | SecurityEvent] = asyncio.Queue(maxsize=COLA_MAX)
        self.enfriamiento = policy.Enfriamiento(segundos=enfriamiento_s)
        self._clave_publica: str | None = None
        # Ventanas de agrupación abiertas: clave → elementos pendientes de enviar como resumen.
        self.ventanas: dict[str, list[Any]] = {}
        self._tareas: set[asyncio.Task[None]] = set()

    # ------------------------------------------------------------ entrada (desde el consumidor MQTT)
    def encolar(self, alert: AlertEvent) -> None:
        por_correo = policy.categoria(alert) in policy.CORREO_CATEGORIAS and bool(
            self.correos_de(alert.bus_id)
        )
        if not por_correo and not any(policy.recibe(rol, alert) for rol in policy.POLITICA):
            return
        self._poner(alert)

    def encolar_seguridad(self, evento: SecurityEvent) -> None:
        self._poner(evento)

    def _poner(self, item: AlertEvent | SecurityEvent) -> None:
        try:
            self.cola.put_nowait(item)
        except asyncio.QueueFull:
            logger.warning("Cola de notificaciones llena; se descarta un aviso (%s)", item.tipo)

    async def correr(self) -> None:
        while True:
            item = await self.cola.get()
            try:
                if isinstance(item, SecurityEvent):
                    await self.notificar_ataque(item)
                else:
                    await self.notificar(item)
            except Exception:  # un aviso problemático no debe detener el despacho
                logger.exception("Fallo al notificar %s", item.tipo)
            finally:
                self.cola.task_done()

    # ------------------------------------------------------------ destinatarios
    def alcance(self, s: push.Suscripcion) -> set[str]:
        if s.rol not in policy.POLITICA:
            return set()
        return {bus for e in self.auth.assignments.scope(s.sujeto, s.rol) for bus in e.buses}  # type: ignore[arg-type]

    def destinatarios(self, alert: AlertEvent, subs: list[push.Suscripcion]) -> list[push.Suscripcion]:
        return [
            s
            for s in subs
            if policy.recibe(s.rol, alert) and alert.bus_id in self.alcance(s)  # type: ignore[arg-type]
        ]

    def empresa_de(self, bus_id: str):  # -> Empresa | None
        return next((e for e in self.auth.assignments.empresas.values() if bus_id in e.buses), None)

    def correos_de(self, bus_id: str) -> list[str]:
        """Correos de la empresa de la unidad (APP_CORREO_EMPRESAS).

        Sin respaldo a la lista general a propósito: emergencias, posventa y resumen diario son para quien
        opera la flota (responsable). La lista general (APP_CORREO_ALERTAS) es de Volvo y no los recibe.
        """
        e = self.empresa_de(bus_id)
        return list(self.correos_empresa.get(e.id, [])) if e else []

    async def _suscripciones(self) -> list[push.Suscripcion]:
        if self.db is None:
            return []
        try:
            return await push.todas(self.db)
        except (OSError, asyncpg.PostgresError) as exc:
            logger.error("No se pudieron leer las suscripciones push (%s)", type(exc).__name__)
            return []

    # ------------------------------------------------------------ alertas
    async def notificar(self, alert: AlertEvent) -> int:
        """Correo (emergencia o posventa) y avisos del navegador. Devuelve cuántos navegadores lo recibieron
        al instante (los agrupados que esperan su ventana no cuentan)."""
        if not self.enfriamiento.permitir(alert.bus_id, alert.tipo):
            return 0
        await self._correo_de_alerta(alert)
        cat = policy.categoria(alert)
        por_sujeto: dict[str, list[push.Suscripcion]] = {}
        for s in self.destinatarios(alert, await self._suscripciones()):
            por_sujeto.setdefault(s.sujeto, []).append(s)
        enviadas = 0
        for sujeto, subs in por_sujeto.items():
            if policy.modo(subs[0].rol, alert) == "agrupado":  # type: ignore[arg-type]
                enviadas += await self._en_ventana(
                    f"u:{sujeto}",
                    alert,
                    self.ventana_s,
                    ahora=lambda a, subs=subs: self._a_todos(subs, policy.payload(a), cat),
                    resumen=lambda pend, sujeto=sujeto: self._resumen_alertas(sujeto, pend),
                )
            else:
                enviadas += await self._a_todos(subs, policy.payload(alert), cat)
        if enviadas:
            logger.info("Aviso %s/%s enviado a %d navegador(es)", alert.bus_id, alert.tipo, enviadas)
        return enviadas

    async def _correo_de_alerta(self, alert: AlertEvent) -> None:
        cat = policy.categoria(alert)
        para = self.correos_de(alert.bus_id)
        if cat not in policy.CORREO_CATEGORIAS or not para:
            return
        s = self.auth.settings
        if cat == "seguridad":
            await self.enviar_correo(policy.correo(alert, s.public_origin, s.zona_horaria), para)
        else:
            e = self.empresa_de(alert.bus_id)
            await self.enviar_correo(
                policy.correo_posventa(
                    alert,
                    e.nombre if e else "tu empresa",
                    s.public_origin,
                    s.zona_horaria,
                    self.contacto_posventa,
                ),
                para,
            )

    async def _resumen_alertas(self, sujeto: str, pendientes: list[AlertEvent]) -> None:
        if self.db is None:
            return
        subs = await push.de_usuario(self.db, sujeto)
        datos = policy.payload(pendientes[0]) if len(pendientes) == 1 else policy.payload_grupo(pendientes)
        await self._a_todos(
            subs, datos, policy.categoria(pendientes[0]) if len(pendientes) == 1 else "operacion"
        )

    # ------------------------------------------------------------ ataques
    async def notificar_ataque(self, evento: SecurityEvent) -> int:
        """Primer ataque: aviso inmediato a los técnicos. Los siguientes se resumen cada `ataques_s`.

        Por correo, igual pero en ventanas de `ataques_correo_s` (una racha no llena la bandeja)."""

        async def a_tecnicos(datos: dict[str, object]) -> int:
            subs = [s for s in await self._suscripciones() if s.rol == "tecnico"]
            return await self._a_todos(subs, datos, "seguridad")

        minutos = max(1, round(self.ataques_s / 60))
        enviadas = await self._en_ventana(
            "ataques",
            evento,
            self.ataques_s,
            ahora=lambda e: a_tecnicos(policy.payload_ataque(e)),
            resumen=lambda pend: a_tecnicos(policy.payload_ataques(len(pend), minutos)),
        )
        if self.correos_tecnicos:
            origen = self.auth.settings.public_origin
            min_correo = max(1, round(self.ataques_correo_s / 60))
            await self._en_ventana(
                "ataques-correo",
                evento,
                self.ataques_correo_s,
                ahora=lambda e: self._correo_ataques([e], origen, None),
                resumen=lambda pend: self._correo_ataques(pend, origen, min_correo),
            )
        return enviadas

    async def _correo_ataques(self, eventos: list[SecurityEvent], origen: str, minutos: int | None) -> int:
        ok = await self.enviar_correo(policy.correo_ataques(eventos, origen, minutos), self.correos_tecnicos)
        return 0 if not ok else len(self.correos_tecnicos)

    # ------------------------------------------------------------ agrupación
    async def _en_ventana(
        self,
        clave: str,
        item: Any,
        segundos: float,
        ahora: Callable[[Any], Awaitable[int]],
        resumen: Callable[[list[Any]], Awaitable[Any]],
    ) -> int:
        """Si no hay ventana abierta, envía `item` ya y abre una; si la hay, lo deja pendiente.

        Al cerrar cada ventana se envía un solo resumen con lo pendiente y se abre otra; si no hubo nada, se
        cierra. Así una racha de alertas produce como máximo un aviso cada `segundos`.
        """
        if clave in self.ventanas:
            self.ventanas[clave].append(item)
            return 0
        self.ventanas[clave] = []
        tarea = asyncio.create_task(self._cerrar_ventana(clave, segundos, resumen))
        self._tareas.add(tarea)
        tarea.add_done_callback(self._tareas.discard)
        return await ahora(item)

    async def _cerrar_ventana(
        self, clave: str, segundos: float, resumen: Callable[[list[Any]], Awaitable[Any]]
    ) -> None:
        while True:
            await asyncio.sleep(segundos)
            pendientes = self.ventanas.get(clave) or []
            if not pendientes:
                self.ventanas.pop(clave, None)
                return
            self.ventanas[clave] = []
            try:
                await resumen(pendientes)
            except Exception:
                logger.exception("Fallo al enviar el aviso agrupado (%s)", clave.split(":")[0])

    # ------------------------------------------------------------ pruebas
    async def probar(self, sujeto: str) -> int:
        """Notificación de prueba a los navegadores del propio usuario."""
        if self.db is None:
            raise NotifierNoDisponible
        datos = {
            "title": "Notificaciones activadas",
            "body": "Así te avisaremos cuando algo necesite tu atención.",
            "tag": "prueba",
            "severidad": "info",
            "url": "/",
        }
        return await self._a_todos(await push.de_usuario(self.db, sujeto), datos, "info")

    async def correo_prueba(self) -> int:
        """Correo de prueba a la lista del servidor. NotifierNoDisponible si el correo no está configurado."""
        if not self.correos:
            raise NotifierNoDisponible
        origen = self.auth.settings.public_origin
        ok = await self.enviar_correo(
            {
                "html": correo_html.render(
                    titulo="Los avisos por correo funcionan",
                    intro="Este es un correo de prueba. Así se verán los avisos de Linked Buses.",
                    tono="ok",
                    etiqueta="Prueba",
                    secciones=[correo_html.Seccion("Qué llega por correo", items=[
                        "Emergencias: salida de emergencia abierta o extintor sin presión",
                        "Posventa: sensores al 80 % y al 90 % de su vida útil",
                        "Seguridad (técnicos): mensajes rechazados por el servidor",
                        "Reportes diarios con los datos en CSV",
                    ])],
                    boton=("Abrir el dashboard", f"{origen}/"),
                ),
                "asunto": "Prueba · avisos por correo de Linked Buses",
                "texto": (
                    "Este es un correo de prueba.\n\n"
                    "Por este medio llegan las emergencias (salida de emergencia abierta, extintor sin "
                    "presión), los "
                    "avisos de posventa cuando un sensor se acerca al final de su vida útil y los reportes "
                    "programados.\n\n"
                    f"Dashboard: {self.auth.settings.public_origin}/\n\n"
                    "— Linked Buses. Aviso automático; no respondas a este correo."
                ),
            },
            self.correos,
            lanzar=True,
        )
        return len(self.correos) if ok else 0

    async def correo_disponible(self) -> bool:
        if not self.correos and not self.correos_empresa:
            return False
        try:
            r = await self.cliente.get(f"{self.url}/correo")
            return r.status_code == 200 and bool(r.json().get("configurado"))
        except (httpx.HTTPError, ValueError):
            return False

    # ------------------------------------------------------------ notifier
    async def enviar_correo(
        self, contenido: dict[str, object], para: list[str] | None = None, lanzar: bool = False
    ) -> bool:
        destino = para if para is not None else self.correos
        if not destino:
            if lanzar:
                raise NotifierNoDisponible
            return False
        try:
            r = await self.cliente.post(f"{self.url}/correo", json={"para": destino[:10], **contenido})
        except httpx.HTTPError as exc:
            logger.error("Notifier no disponible para correo (%s)", type(exc).__name__)
            if lanzar:
                raise NotifierNoDisponible from exc
            return False
        if r.status_code == 503 and lanzar:
            raise NotifierNoDisponible
        if r.status_code != 202:
            logger.warning("No se pudo enviar el correo (HTTP %d)", r.status_code)
            return False
        return True

    async def _a_todos(
        self, subs: list[push.Suscripcion], datos: dict[str, object], cat: policy.Categoria
    ) -> int:
        enviadas = 0
        for s in subs:
            if await self.enviar(s, datos, cat):
                enviadas += 1
        return enviadas

    async def enviar(self, s: push.Suscripcion, datos: dict[str, object], cat: policy.Categoria) -> bool:
        cuerpo = {
            "suscripcion": {"endpoint": s.endpoint, "keys": {"p256dh": s.p256dh, "auth": s.auth}},
            "datos": datos,
            "ttl": policy.TTL_S.get(cat, 600),
            "urgencia": policy.URGENCIA.get(cat, "normal"),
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
        for t in list(self._tareas):
            t.cancel()
        await self.cliente.aclose()
