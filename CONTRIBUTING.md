# Guía de trabajo en equipo

## Áreas y responsables

| Área | Carpeta | Responsable(s) |
|---|---|---|
| Edge / hardware | `edge-device/` | _por asignar_ |
| Backend | `backend-api/`, `database/` | _por asignar_ |
| Frontend | `frontend-dashboard/` | _por asignar_ |
| Infra y ciberseguridad | `docker-compose.yml`, `mqtt-broker/`, `scripts/` | _por asignar_ |
| Documentación | `docs/` | _por asignar_ |

Los contratos en `shared/contracts/` son propiedad **compartida**: cualquier cambio necesita aprobación de Edge,
Backend y Frontend.

## Ramas

- `main`: protegida; solo vía PR con CI en verde y ≥1 aprobación. Siempre desplegable para la demo.
- `develop`: integración diaria.
- Trabajo: `feat/<area>-<descripcion>`, `fix/<area>-<descripcion>`, `docs/<tema>`, `sec/<tema>`.
  Ej.: `feat/backend-repository-inserts`, `sec/mqtt-crl`.

La protección de ramas, etiquetas, milestones y el backlog se aplican con `./scripts/github-setup.sh`
(PR obligatorio, 1 aprobación, CI `backend`/`edge`/`secret-scan` en verde, historial lineal, sin force-push).
La rama por defecto es `develop`: los PRs apuntan ahí; `main` solo recibe PRs desde `develop`.

## Commits (Conventional Commits)

```
feat(backend): persistir eventos de seguridad
fix(edge): persistir seq antes de publicar
sec(broker): habilitar crlfile
docs(threat-model): agregar T17
```

## Flujo

1. Toma un issue (o créalo con la plantilla) y asígnatelo.
2. Rama desde `develop`, PRs pequeños (< 400 líneas).
3. `make test lint` en local antes de abrir el PR.
4. Llena el checklist de seguridad de la plantilla de PR.
5. Squash merge a `develop`; `develop` → `main` antes de cada demo.

## Definición de terminado

- Tests para la lógica nueva (especialmente validaciones de seguridad).
- Documentación actualizada si cambia un control, una limitación o el contrato.
- Sin secretos, sin `TODO` sin issue asociado.

## Entorno local

```bash
cp .env.example .env
make secrets            # PKI + contraseñas + claves HMAC en ./secrets (no versionado)
sudo make perms         # dueño correcto por servicio (contenedores sin root)
make up                 # docker compose up -d --build
```
