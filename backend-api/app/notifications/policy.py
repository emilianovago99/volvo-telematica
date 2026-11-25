"""Reglas de las notificaciones push: quién recibe qué, cada cuánto y con qué contenido.

Decisiones (ver docs/notificaciones.md):
  - Por rol y severidad. El chofer no recibe notificaciones en el celular: va manejando.
  - Contenido mínimo: unidad + tipo de alerta con texto fijo, sin valores de sensores ni nombres. La
    notificación pasa por el servicio push del navegador (Google, Mozilla, Apple) y se ve en la
    pantalla de bloqueo.
  - Anti-spam: el motor de alertas ya emite una sola vez mientras la condición sigue activa; además,
    una misma alerta (unidad + tipo) no se vuelve a notificar antes de COOLDOWN_S aunque oscile.
  - Solo se envía a servicios push conocidos (evita que el notificador haga peticiones a URLs
    arbitrarias que un usuario registre como "suscripción": SSRF).
"""

import time
from dataclasses import dataclass, field
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

from app.contracts import AlertEvent, Severidad
from app.security.auth import Role

COOLDOWN_S = 600

# Severidades que se notifican a cada rol.
POLITICA: dict[Role, frozenset[Severidad]] = {
    "tecnico": frozenset({"critica"}),
    "responsable": frozenset({"critica", "advertencia"}),
    "chofer": frozenset(),
}

# Texto fijo por tipo de alerta (sin valores). Tipos nuevos usan ETIQUETA_GENERICA.
ETIQUETAS: dict[str, str] = {
    "ac_temp_alta": "Aire acondicionado por encima del rango",
    "ac_temp_baja": "Aire acondicionado por debajo del rango",
    "wc_nivel_bajo": "Nivel del sanitario bajo",
    "wc_puerta_abierta_prolongada": "Puerta del sanitario abierta demasiado tiempo",
    "luz_baja": "Iluminación interior baja",
    "cabina_temp_alta": "Temperatura de cabina alta",
    "cabina_temp_baja": "Temperatura de cabina baja",
    "cabina_humedad_alta": "Humedad de cabina alta",
    "cabina_humedad_baja": "Humedad de cabina baja",
    "cabina_co2_alto": "CO₂ alto en cabina",
    "wc_agua_baja": "Agua del lavabo baja",
    "extintor_sin_presion": "Extintor sin presión",
    "salida_emergencia_abierta": "Salida de emergencia abierta",
}
# Vida útil de sensores (app/vida_util.py): aviso preventivo (ámbar) y cambio prioritario (rojo).
_SENSOR_VIDA = {"ac_temp_c": "temperatura del A/C", "wc_nivel_pct": "nivel del sanitario",
                "wc_puerta_abierta": "puerta del sanitario"}
for _s, _n in _SENSOR_VIDA.items():
    ETIQUETAS[f"vida_util_ambar_{_s}"] = f"Programar cambio del sensor de {_n}"
    ETIQUETAS[f"vida_util_rojo_{_s}"] = f"Cambio prioritario del sensor de {_n}"
ETIQUETA_GENERICA = "Revisa el estado de la unidad"

TITULO: dict[Severidad, str] = {
    "critica": "Alerta crítica",
    "advertencia": "Atención",
    "info": "Aviso",
}

# Servicios push de los navegadores (Chrome/Edge/Android, Firefox, Safari/iOS, Edge legacy).
PUSH_HOSTS = (
    "fcm.googleapis.com",                 # Chrome, Edge, Android
    "updates.push.services.mozilla.com",  # Firefox
    "push.apple.com",                     # Safari / iOS (web.push.apple.com)
    "notify.windows.com",                 # Edge heredado
)
MAX_ENDPOINT = 1024
MAX_CLAVE = 256


# Severidades que también se envían por correo a la lista del servidor (APP_CORREO_ALERTAS). Solo lo
# urgente: el correo es más lento y más invasivo que el aviso del navegador.
CORREO_SEVERIDADES: frozenset[Severidad] = frozenset({"critica"})


def recibe(role: Role, severidad: Severidad) -> bool:
    return severidad in POLITICA.get(role, frozenset())


def endpoint_permitido(endpoint: str) -> bool:
    if not endpoint or len(endpoint) > MAX_ENDPOINT:
        return False
    try:
        url = urlsplit(endpoint)
    except ValueError:
        return False
    if url.scheme != "https" or url.username or url.password or url.port not in (None, 443):
        return False
    host = (url.hostname or "").lower()
    return any(host == h or host.endswith("." + h) for h in PUSH_HOSTS)


def payload(alert: AlertEvent) -> dict[str, object]:
    """Contenido que verá el usuario. `tag` agrupa: la misma alerta reemplaza a la anterior."""
    return {
        "title": f"{TITULO[alert.severidad]} · {alert.bus_id}",
        "body": ETIQUETAS.get(alert.tipo, ETIQUETA_GENERICA),
        "tag": f"{alert.bus_id}:{alert.tipo}",
        "severidad": alert.severidad,
        "url": "/",
    }


def correo(alert: AlertEvent, origen: str, zona: str) -> dict[str, object]:
    """Asunto y texto del correo. Igual de mínimo que el aviso: sin valores de sensores."""
    etiqueta = ETIQUETAS.get(alert.tipo, ETIQUETA_GENERICA)
    try:
        hora = alert.creada_en.astimezone(ZoneInfo(zona)).strftime("%d/%m/%Y %H:%M")
    except (KeyError, ValueError):
        hora = alert.creada_en.strftime("%d/%m/%Y %H:%M UTC")
    return {
        "asunto": f"{TITULO[alert.severidad]} · {alert.bus_id} — {etiqueta}",
        "texto": (
            f"{TITULO[alert.severidad]} en la unidad {alert.bus_id}.\n\n"
            f"{etiqueta}\n"
            f"Detectada: {hora}\n\n"
            f"Revisa el detalle en el dashboard: {origen}/\n\n"
            "— Linked Buses. Aviso automático; no respondas a este correo."
        ),
    }


@dataclass
class Enfriamiento:
    """Evita repetir la misma alerta (unidad + tipo) antes de `segundos`."""

    segundos: float = COOLDOWN_S
    _ultimo: dict[tuple[str, str], float] = field(default_factory=dict)

    def permitir(self, bus_id: str, tipo: str, ahora: float | None = None) -> bool:
        ahora = time.monotonic() if ahora is None else ahora
        clave = (bus_id, tipo)
        previo = self._ultimo.get(clave)
        if previo is not None and ahora - previo < self.segundos:
            return False
        self._ultimo[clave] = ahora
        return True
