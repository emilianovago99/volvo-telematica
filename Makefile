.PHONY: help secrets perms clean-secrets up down logs ps config migrar test test-backend test-notifier test-edge lint

help:            ## Muestra esta ayuda
	@grep -E '^[a-z-]+:.*##' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-14s %s\n", $$1, $$2}'

secrets:         ## Genera PKI de desarrollo, contraseñas y claves HMAC en ./secrets
	./scripts/gen-dev-pki.sh
	./scripts/gen-dev-secrets.sh

perms:           ## (sudo) Asigna dueños/permisos de ./secrets por servicio
	./scripts/apply-secret-perms.sh

clean-secrets:   ## (sudo) Borra TODOS los secretos generados (luego: make secrets && sudo make perms)
	@[ "$$(id -u)" -eq 0 ] || { echo "Ejecutar con sudo"; exit 1; }
	rm -rf secrets/pki secrets/mqtt-broker secrets/database secrets/backend-api secrets/frontend-dashboard secrets/devices
	@echo "Secretos borrados. Si cambian las contraseñas de BD, borra también el volumen: docker compose down -v"

migrar:          ## Aplica el SQL idempotente (init/04+ y migrations/) a una BD que ya existe
	@for f in database/init/0[4-9]*.sql database/migrations/*.sql; do \
	  echo "[migrar] $$f"; \
	  docker compose exec -T database psql -q -v ON_ERROR_STOP=1 -U volvo_admin -d volvo_telemetry < $$f \
	    2>&1 | grep -v "already exists, skipping" || true; \
	done

config:          ## Valida docker-compose.yml
	docker compose config -q

up:              ## Construye y levanta los servicios de la demo
	docker compose up -d --build

down:            ## Detiene los servicios (conserva volúmenes)
	docker compose down

logs:            ## Sigue los logs
	docker compose logs -f --tail=100

ps:              ## Estado de los servicios
	docker compose ps

test: test-backend test-notifier test-edge  ## Ejecuta todos los tests

test-backend:
	cd backend-api && python -m pytest -q

test-notifier:
	cd notifier && python -m pytest -q tests

test-edge:
	cd edge-device && python -m pytest -q tests

lint:            ## Lint de Python
	cd backend-api && ruff check .
	cd notifier && ruff check --config ../backend-api/pyproject.toml .
	cd edge-device && ruff check --config ../backend-api/pyproject.toml .
