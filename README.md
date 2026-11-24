# Sistema ciberseguro de detección y transmisión telemática para autobuses

Reto **Volvo Group México — HackaTec**. Captura independiente y no intrusiva de variables de carrocería
(aire acondicionado, sanitarios, iluminación interior y sistemas auxiliares) y su transmisión segura a un sistema
central con dashboard en tiempo real.

> **Principio rector:** cero interferencia con el bus CAN. Los sensores son propios y no hay conexión
> física ni lógica con los sistemas del vehículo.

> Acceso web: demo local con Keycloak, tres roles y asignaciones por unidad. No es una identidad corporativa
> certificada ni está lista para producción; consulta [limitaciones](docs/limitaciones.md).

```
Sensores ─► Arduino UNO Q (Debian) ══MQTTS 8883 · mTLS · HMAC══► Mosquitto ─► FastAPI ─► PostgreSQL
                                                                                  │
                                       Navegador ◄══HTTPS 443══ nginx + React ◄──┘ (/api, /ws/live)
```

## Estructura

```
├── docker-compose.yml        # Servicios segmentados, incluidos backend y Keycloak de demo
├── mqtt-broker/config/       # mosquitto.conf (TLS, mTLS, sin anónimos) + ACL por bus_id
├── database/init/            # 01_schema.sql, 02_roles.sql, 03_set_passwords.sh
├── backend-api/              # FastAPI + aiomqtt + asyncpg + WebSockets
│   └── app/security/         # firma HMAC, anti-replay, pipeline de validación, auditoría
├── frontend-dashboard/       # React + Vite + Tailwind + three.js (R3F), servido por nginx
├── edge-device/              # Publicador para Arduino UNO Q (Debian) + unit systemd endurecido
├── identity/                 # Grupos y usuarios de demostración para Keycloak
├── shared/contracts/         # Contrato de telemetría (JSON Schema, spec de firma, vectores de prueba)
├── scripts/                  # Generación de PKI, secretos y permisos
├── docs/                     # Entregables: arquitectura, amenazas, controles, limitaciones, validación
└── secrets/                  # Generado localmente, NUNCA versionado
```

## Inicio rápido (Rocky Linux, SELinux enforcing)

```bash
cp .env.example .env              # ajustar PUBLIC_HOST
make secrets                      # CA de desarrollo, certificados, contraseñas, claves HMAC
sudo make perms                   # dueños por UID de cada contenedor
sudo firewall-cmd --permanent --add-port=443/tcp --add-port=8883/tcp && sudo firewall-cmd --reload
make up
```

Guía completa (Docker, simulador de autobús, dashboard y pruebas de ataque): **[docs/ejecucion-local.md](docs/ejecucion-local.md)**.

## Documentación (entregables del reto)

| Entregable | Documento |
|---|---|
| Diagrama de arquitectura | [docs/arquitectura.md](docs/arquitectura.md) |
| Modelo básico de amenazas | [docs/modelo-amenazas.md](docs/modelo-amenazas.md) |
| Controles implementados | [docs/controles-seguridad.md](docs/controles-seguridad.md) |
| Limitaciones | [docs/limitaciones.md](docs/limitaciones.md) |
| Plan de validación | [docs/plan-validacion.md](docs/plan-validacion.md) |
| Contrato de datos | [shared/contracts/README.md](shared/contracts/README.md) |
| Backlog inicial | [docs/backlog-inicial.md](docs/backlog-inicial.md) |
| Design system (UI) | [docs/design-system.md](docs/design-system.md) |
| Sensores configurables por unidad | [docs/sensores-configurables.md](docs/sensores-configurables.md) |

Para contribuir, lee [CONTRIBUTING.md](CONTRIBUTING.md) y [SECURITY.md](SECURITY.md).

## Stack (100 % software libre)

Python 3.12 · FastAPI · aiomqtt · asyncpg · Eclipse Mosquitto 2.0 · PostgreSQL 16 · React 18 · Vite ·
TailwindCSS 4 · three.js / @react-three/fiber · nginx · Docker Compose · Rocky Linux · Debian.
