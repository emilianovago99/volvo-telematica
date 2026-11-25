"""Configuración del backend.

Los valores NO sensibles llegan por variables de entorno (prefijo APP_).
Los secretos se leen SIEMPRE desde archivos montados en /run/secrets/app (nunca desde env vars),
para que no aparezcan en `docker inspect`, en /proc/<pid>/environ ni en logs.
"""

import json
from functools import cached_property, lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


def _lista(valor: str) -> list[str]:
    return [c.strip() for c in valor.split(",") if c.strip()]


def _read_secret(path: Path) -> str:
    return path.read_text(encoding="utf-8").strip()


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="APP_", extra="ignore")

    # MQTT
    mqtt_host: str = "mqtt-broker"
    mqtt_port: int = 8883
    mqtt_client_id: str = "backend-api"
    mqtt_topic: str = "volvo/buses/+/telemetry"

    # PostgreSQL
    db_host: str = "database"
    db_port: int = 5432
    db_name: str = "volvo_telemetry"
    db_writer_user: str = "telemetry_writer"
    db_reader_user: str = "dashboard_reader"

    # Seguridad del contrato
    max_clock_skew_s: int = 30
    max_payload_bytes: int = 4096

    secrets_dir: Path = Path("/run/secrets/app")
    log_level: str = "INFO"

    public_origin: str = "https://localhost"
    oidc_issuer: str = "https://localhost/identity/realms/volvo-demo"
    oidc_internal_url: str = "http://keycloak:8080/identity/realms/volvo-demo"
    oidc_client_id: str = "dashboard"
    assignments_file: Path = Path("/srv/config/assignments.json")
    # Sesión del dashboard: se renueva con el uso. Vence tras `session_inactividad_s` sin usarse (7 días) y,
    # en cualquier caso, a los `session_max_s` de haber entrado (30 días).
    session_inactividad_s: int = 7 * 24 * 3600
    session_max_s: int = 30 * 24 * 3600
    # Servicio de envío de notificaciones push (única salida a internet; red_notificaciones).
    notifier_url: str = "http://notifier:8080"
    # Capacidad del tanque de agua limpia del sanitario (L): escala el % que mide el HC-SR04 (Ingeniería).
    tanque_agua_l: float = 200.0
    # Calibración del nivel por unidad mientras el equipo manda otra escala (app/calibracion.py):
    # "VOLVO-9800-01=78.8:100" = lo que manda con el recipiente vacío : lo que mandaría lleno.
    calibracion_nivel: str = ""
    # Lista general de Volvo, separada por coma (APP_CORREO_ALERTAS): prueba de correo y, si no hay
    # APP_CORREO_TECNICOS, reportes y ataques del técnico. NO recibe lo de las empresas (emergencias,
    # posventa).
    # Se configura en el .env del servidor, nunca en el repo (son direcciones reales).
    correo_alertas: str = ""
    # Zona horaria para la hora que aparece en los correos y para programar los reportes.
    zona_horaria: str = "America/Mexico_City"
    # Correos por empresa (emergencias, posventa y resumen diario), JSON: {"omnibus": ["jefe@..."]}
    # (APP_CORREO_EMPRESAS). Una empresa sin lista no recibe esos correos.
    correo_empresas: str = ""
    # Correos de los técnicos de Volvo (reporte diario de confiabilidad y ataques), separados por coma.
    # Vacío = APP_CORREO_ALERTAS.
    correo_tecnicos: str = ""
    # Contacto que aparece en los correos de posventa (vida útil de sensores).
    contacto_posventa: str = "tu distribuidor autorizado de Volvo Buses"
    # Reportes por correo (hora local), todos los días: resumen al responsable y confiabilidad al técnico.
    resumen_diario_hora: int = 7
    resumen_tecnico_hora: int = 8
    # La misma alerta de una unidad (o su contraria: alta/baja) no se vuelve a avisar ni a enviar por correo
    # antes de esto. Evita ráfagas cuando un valor oscila cerca del umbral (p. ej. al mover los sensores en
    # una demostración). El dashboard sí muestra cada alerta.
    notif_enfriamiento_s: int = 3600

    @property
    def correos_alertas(self) -> list[str]:
        return _lista(self.correo_alertas)

    @property
    def correos_tecnicos(self) -> list[str]:
        return _lista(self.correo_tecnicos) or self.correos_alertas

    @property
    def correos_por_empresa(self) -> dict[str, list[str]]:
        try:
            raw = json.loads(self.correo_empresas) if self.correo_empresas.strip() else {}
        except json.JSONDecodeError:
            return {}
        if not isinstance(raw, dict):
            return {}
        return {
            str(k): [c.strip() for c in v if isinstance(c, str) and c.strip()]
            for k, v in raw.items() if isinstance(v, list)
        }

    # --- Rutas de material TLS (mTLS hacia el broker) ---
    @property
    def mqtt_ca_file(self) -> Path:
        return self.secrets_dir / "ca.crt"

    @property
    def mqtt_cert_file(self) -> Path:
        return self.secrets_dir / "client.crt"

    @property
    def mqtt_key_file(self) -> Path:
        return self.secrets_dir / "client.key"

    # --- Secretos (leídos bajo demanda) ---
    @property
    def db_writer_password(self) -> str:
        return _read_secret(self.secrets_dir / "db_writer_password")

    @property
    def db_reader_password(self) -> str:
        return _read_secret(self.secrets_dir / "db_reader_password")

    @cached_property
    def device_keys(self) -> dict[str, bytes]:
        """Mapa bus_id -> clave HMAC (bytes). Archivo: device_keys.json {"VOLVO-9800-01": "<hex>"}."""
        raw = json.loads(_read_secret(self.secrets_dir / "device_keys.json"))
        return {bus_id: bytes.fromhex(key_hex) for bus_id, key_hex in raw.items()}


@lru_cache
def get_settings() -> Settings:
    return Settings()
