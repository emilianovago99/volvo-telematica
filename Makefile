.PHONY: help secrets perms up down logs ps config test test-backend test-edge lint clean-secrets

help:            ## Muestra esta ayuda
	@grep -E '^[a-z-]+:.*##' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-14s %s\n", $$1, $$2}'

secrets:         ## Genera PKI de desarrollo, contraseñas y claves HMAC en ./secrets
	./scripts/gen-dev-pki.sh
	./scripts/gen-dev-secrets.sh

perms:           ## (sudo) Asigna dueños/permisos de ./secrets por servicio
	./scripts/apply-secret-perms.sh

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

test: test-backend test-edge  ## Ejecuta todos los tests

test-backend:
	cd backend-api && python -m pytest -q

test-edge:
	cd edge-device && python -m pytest -q tests

lint:            ## Lint de Python
	cd backend-api && ruff check .
	cd edge-device && ruff check --config ../backend-api/pyproject.toml .
