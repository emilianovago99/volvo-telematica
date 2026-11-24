#!/usr/bin/env bash
# Hook de certbot (--deploy-hook): copia el certificado de Let's Encrypt al contenedor web y lo recarga.
# certbot lo ejecuta como root tras emitir o renovar; RENEWED_LINEAGE = /etc/letsencrypt/live/<dominio>.
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "Ejecutar con sudo"; exit 1; }

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LIVE="${RENEWED_LINEAGE:-/etc/letsencrypt/live/${1:?uso: instalar-certificado.sh <dominio>}}"
D="$ROOT/secrets/frontend-dashboard"

install -o 101 -g 101 -m 0400 "$LIVE/fullchain.pem" "$D/server.crt"
install -o 101 -g 101 -m 0400 "$LIVE/privkey.pem"   "$D/server.key"
cd "$ROOT"
docker compose -f docker-compose.yml -f docker-compose.prod.yml exec -T frontend-dashboard nginx -s reload \
  || docker compose -f docker-compose.yml -f docker-compose.prod.yml restart frontend-dashboard
echo "[cert] certificado instalado desde $LIVE"
