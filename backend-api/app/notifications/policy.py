"""Reglas de las notificaciones: quién recibe qué, por qué canal, cada cuánto y con qué contenido.

Decisiones (ver docs/notificaciones.md):
  - Por ROL y CATEGORÍA, no por severidad: cada quien recibe lo que puede atender.
      · Responsable (opera la flota): seguridad del pasajero al instante; operación y unidades sin señal
        agrupadas; mantenimiento (sensor al 90 % de su vida útil) en silencio.
      · Técnico (Volvo, producto): ataques al instante (después, un resumen cada 15 min) y unidades sin señal
        por más de 1 h. Lo operativo lo ve en el dashboard y en el reporte semanal, no en el celular.
      · Chofer: nada en el celular; va manejando.
  - Correo: emergencias (seguridad del pasajero) y posventa (vida útil) a la empresa de la unidad; reportes
    programados (reportes.py).
  - Contenido mínimo en el aviso: unidad + texto fijo, sin valores de sensores ni nombres. La notificación
    pasa por el servicio push del navegador (Google, Mozilla, Apple) y se ve en la pantalla de bloqueo.
  - Anti-spam: el motor de alertas emite una sola vez mientras la condición sigue activa; una misma alerta
    (unidad + tipo) no se repite antes de COOLDOWN_S; los avisos "agrupados" se juntan en ventanas de
    VENTANA_S por usuario.
  - Solo se envía a servicios push conocidos (evita que el notificador haga peticiones a URLs
    arbitrarias que un usuario registre como "suscripción": SSRF).
"""

import time
from dataclasses import dataclass, field
from typing import Literal
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

from app.contracts import AlertEvent, SecurityEvent, Severidad
from app.security.auth import Role

COOLDOWN_S = 600
# Ventana de agrupación por usuario: el primer aviso sale al instante; lo que llegue en los siguientes
# VENTANA_S se envía junto en un solo aviso ("3 unidades requieren atención").
VENTANA_S = 180
# Ataques: el primero al instante; después, como máximo un resumen cada ATAQUES_S.
ATAQUES_S = 900
# Unidad sin datos: aviso al responsable a los 15 min y al técnico a la hora.
SIN_SENAL_RESPONSABLE_S = 15 * 60
SIN_SENAL_TECNICO_S = 60 * 60
SIN_SENAL = "sin_senal"                        # se guarda como alerta (bitácora y análisis de conectividad)
SIN_SENAL_PROLONGADA = "sin_senal_prolongada"  # solo aviso al técnico

Categoria = Literal["seguridad", "operacion", "senal", "mantenimiento", "info"]
Modo = Literal["inmediato", "agrupado", "silencioso"]


def categoria(alert: AlertEvent) -> Categoria:
    t = alert.tipo
    if t.startswith(("extintor_", "salida_emergencia")):
        return "seguridad"
    if t.startswith("vida_util_"):
        return "mantenimiento"
    if t.startswith(SIN_SENAL):
        return "senal"
    if alert.severidad == "info":
        return "info"
    return "operacion"


# Qué hace cada rol con cada categoría (ausente = no recibe aviso; lo ve en el dashboard).
POLITICA: dict[Role, dict[Categoria, Modo]] = {
    "responsable": {
        "seguridad": "inmediato", "operacion": "agrupado", "senal": "agrupado", "mantenimiento": "silencioso",
    },
    "tecnico": {"senal": "agrupado"},  # + ataques (eventos de seguridad), ver notificar_ataque
    "chofer": {},
}

# Lo que se le explica a cada rol en el dashboard ("Avisos en este dispositivo").
DESCRIPCION: dict[Role, list[str]] = {
    "responsable": [
        "Emergencias (extintor, salida de emergencia) al instante",
        "Unidades que requieren atención o sin señal (15 min), agrupadas",
        "Sensores que ya hay que cambiar, sin sonido",
    ],
    "tecnico": [
        "Ataques bloqueados al instante; después, un resumen cada 15 min",
        "Unidades sin señal por más de 1 hora",
    ],
    "chofer": [],
}


def modo(role: Role, alert: AlertEvent) -> Modo | None:
    """Cómo recibe `role` esta alerta en el navegador; None = no se le avisa."""
    cat = categoria(alert)
    m = POLITICA.get(role, {}).get(cat)
    if m is None:
        return None
    if cat == "mantenimiento" and not alert.tipo.startswith("vida_util_rojo_"):
        return None  # 80 %: va por correo de posventa y al dashboard, no al celular
    if cat == "senal":
        esperado = SIN_SENAL_PROLONGADA if role == "tecnico" else SIN_SENAL
        if alert.tipo != esperado:
            return None
    return m


def recibe(role: Role, alert: AlertEvent) -> bool:
    return modo(role, alert) is not None


def aplica(role: Role) -> bool:
    """El rol recibe algún aviso en el navegador."""
    return bool(POLITICA.get(role)) or role == "tecnico"


# Correo: emergencias y posventa a la empresa de la unidad.
CORREO_CATEGORIAS: frozenset[Categoria] = frozenset({"seguridad", "mantenimiento"})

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
ETIQUETAS[SIN_SENAL] = "Sin datos de la unidad desde hace 15 minutos"
ETIQUETAS[SIN_SENAL_PROLONGADA] = "Sin datos de la unidad desde hace más de 1 hora"
ETIQUETA_GENERICA = "Revisa el estado de la unidad"

TITULO: dict[Categoria, str] = {
    "seguridad": "Emergencia",
    "operacion": "Atención",
    "senal": "Sin señal",
    "mantenimiento": "Mantenimiento",
    "info": "Aviso",
}
# Prioridad que entiende el service worker (sw.js): "critica" se queda en pantalla hasta atenderla.
PRIORIDAD: dict[Categoria, Severidad] = {
    "seguridad": "critica", "operacion": "advertencia", "senal": "advertencia",
    "mantenimiento": "info", "info": "info",
}
# Urgencia y vigencia del mensaje en el servicio push (Web Push: Urgency y TTL).
URGENCIA: dict[Categoria, str] = {
    "seguridad": "high", "operacion": "normal", "senal": "normal", "mantenimiento": "low", "info": "low",
}
TTL_S: dict[Categoria, int] = {
    "seguridad": 3600, "operacion": 1800, "senal": 1800, "mantenimiento": 86400, "info": 600,
}

# Texto fijo por tipo de rechazo (nunca datos del mensaje: los controla el atacante).
ATAQUE_ETIQUETA: dict[str, str] = {
    "firma_invalida": "firma inválida",
    "replay_seq": "mensaje repetido (replay)",
    "replay_nonce": "mensaje repetido (replay)",
    "fuera_de_ventana": "mensaje fuera de su ventana de tiempo",
    "esquema_invalido": "formato inválido",
    "payload_malformado": "formato inválido",
    "topico_no_coincide": "tópico que no corresponde a la unidad",
    "bus_desconocido": "unidad desconocida",
    "bus_no_registrado": "unidad no registrada",
}

PUSH_HOSTS = (
    "fcm.googleapis.com",                 # Chrome, Edge, Android
    "updates.push.services.mozilla.com",  # Firefox
    "push.apple.com",                     # Safari / iOS (web.push.apple.com)
    "notify.windows.com",                 # Edge heredado
)
MAX_ENDPOINT = 1024
MAX_CLAVE = 256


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


def minuscula_inicial(texto: str) -> str:
    """"Temperatura del A/C" → "temperatura del A/C" (respeta siglas)."""
    return texto[:1].lower() + texto[1:]


def etiqueta(alert: AlertEvent) -> str:
    return ETIQUETAS.get(alert.tipo, ETIQUETA_GENERICA)


def payload(alert: AlertEvent) -> dict[str, object]:
    """Contenido que verá el usuario. `tag` agrupa: la misma alerta reemplaza a la anterior."""
    cat = categoria(alert)
    return {
        "title": f"{TITULO[cat]} · {alert.bus_id}",
        "body": etiqueta(alert),
        "tag": f"{alert.bus_id}:{alert.tipo}",
        "severidad": PRIORIDAD[cat],
        "url": "/#tab=mantenimiento" if cat == "mantenimiento" else "/",
    }


def payload_grupo(alertas: list[AlertEvent]) -> dict[str, object]:
    """Un solo aviso para varias alertas juntas en la ventana de agrupación."""
    unidades = sorted({a.bus_id for a in alertas})
    lineas = [f"{a.bus_id}: {etiqueta(a)}" for a in alertas[:3]]
    if len(alertas) > 3:
        lineas.append(f"y {len(alertas) - 3} más")
    n = len(unidades)
    return {
        "title": f"{n} {'unidad requiere' if n == 1 else 'unidades requieren'} atención",
        "body": "\n".join(lineas),
        "tag": "grupo",
        "severidad": "advertencia",
        "url": "/",
    }


def payload_ataque(evento: SecurityEvent) -> dict[str, object]:
    return {
        "title": "Ataque bloqueado",
        "body": f"Se rechazó un mensaje: {ATAQUE_ETIQUETA.get(evento.tipo, 'mensaje no válido')}.",
        "tag": "ataques",
        "severidad": "critica",
        "url": "/#tab=seguridad",
    }


def payload_ataques(n: int, minutos: int) -> dict[str, object]:
    return {
        "title": "Ataques bloqueados",
        "body": f"{n} {'mensaje rechazado' if n == 1 else 'mensajes rechazados'} "
                f"en los últimos {minutos} min.",
        "tag": "ataques",
        "severidad": "critica",
        "url": "/#tab=seguridad",
    }


def _hora(alert: AlertEvent, zona: str) -> str:
    try:
        return alert.creada_en.astimezone(ZoneInfo(zona)).strftime("%d/%m/%Y %H:%M")
    except (KeyError, ValueError):
        return alert.creada_en.strftime("%d/%m/%Y %H:%M UTC")


def correo(alert: AlertEvent, origen: str, zona: str) -> dict[str, object]:
    """Correo de emergencia. Igual de mínimo que el aviso: sin valores de sensores."""
    cat = categoria(alert)
    return {
        "asunto": f"{TITULO[cat]} · {alert.bus_id} — {etiqueta(alert)}",
        "texto": (
            f"{TITULO[cat]} en la unidad {alert.bus_id}.\n\n"
            f"{etiqueta(alert)}\n"
            f"Detectada: {_hora(alert, zona)}\n\n"
            f"Revisa el detalle en el dashboard: {origen}/\n\n"
            "— Linked Buses. Aviso automático; no respondas a este correo."
        ),
    }


def correo_posventa(
    alert: AlertEvent, empresa: str, origen: str, zona: str, contacto: str,
) -> dict[str, object]:
    """Correo de posventa al responsable cuando un sensor llega al 80 % o al 90 % de su vida útil.

    Le dice qué pasa, qué le recomendamos hacer, qué refacción pedir y a quién contactar.
    """
    from app.vida_util import CATALOGO  # import diferido: vida_util importa contratos, no policy

    rojo = alert.tipo.startswith("vida_util_rojo_")
    sensor = alert.tipo.removeprefix("vida_util_rojo_").removeprefix("vida_util_ambar_")
    cat = CATALOGO.get(sensor)
    nombre = minuscula_inicial(cat.nombre) if cat else "un sensor"
    refaccion = f"sensor {cat.modelo}" if cat else "sensor de reemplazo"
    pct = f"{alert.valor:.0f} %" if alert.valor is not None else ("90 %" if rojo else "80 %")
    recomendacion = (
        "Cambio prioritario: agenda el cambio esta semana. Pasado el 90 % la probabilidad de falla aumenta y "
        "un sensor que falla deja de avisar si algo sale de rango en ruta."
        if rojo else
        "Programa el cambio en el próximo servicio de la unidad, así no tienes que sacarla de ruta "
        "solo para esto."
    )
    return {
        "asunto": f"{'Cambio prioritario' if rojo else 'Mantenimiento próximo'} · {alert.bus_id} "
                  f"— sensor de {nombre}",
        "texto": (
            f"Hola, equipo de {empresa}:\n\n"
            f"El sensor de {nombre} de la unidad {alert.bus_id} llegó al {pct} de su vida útil "
            f"({_hora(alert, zona)}).\n"
            f"{alert.mensaje}.\n\n"
            f"Recomendación\n{recomendacion}\n\n"
            f"Refacción: {refaccion}.\n"
            f"Contacto de posventa: {contacto}\n\n"
            "Cuando lo cambies, regístralo en el dashboard (Mantenimiento → Registrar cambio) "
            "para reiniciar el "
            f"contador: {origen}/#tab=mantenimiento\n\n"
            "— Linked Buses · Posventa. Aviso automático; no respondas a este correo."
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
