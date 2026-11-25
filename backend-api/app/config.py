"""Configuración del backend.

Los valores NO sensibles llegan por variables de entorno (prefijo APP_).
Los secretos se leen SIEMPRE desde archivos montados en /run/secrets/app (nunca desde env vars),
para que no aparezcan en `docker inspect`, en /proc/<pid>/environ ni en logs.
"""

import json
from functools import cached_property, lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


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
    session_lifetime_s: int = 900
    # Servicio de envío de notificaciones push (única salida a internet; red_notificaciones).
    notifier_url: str = "http://notifier:8080"
    # Capacidad del tanque de agua limpia del sanitario (L): escala el % que mide el HC-SR04 (Ingeniería).
    tanque_agua_l: float = 200.0
    # Destinatarios de las alertas críticas por correo, separados por coma (APP_CORREO_ALERTAS). Vacío = sin
    # correo. Se configura en el .env del servidor, nunca en el repo (son direcciones reales).
    correo_alertas: str = ""
    # Zona horaria para la hora que aparece en los correos.
    zona_horaria: str = "America/Mexico_City"

    @property
    def correos_alertas(self) -> list[str]:
        return [c.strip() for c in self.correo_alertas.split(",") if c.strip()]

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
