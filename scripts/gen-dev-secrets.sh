#!/usr/bin/env bash
# Genera contraseñas de BD y claves HMAC por autobús. Idempotente (FORCE=1 para rotar).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
S="$ROOT/secrets"
BUS_IDS="${BUS_IDS:-VOLVO-9800-01}"
FORCE="${FORCE:-0}"
umask 077

# Si `sudo make perms` ya se aplicó, los directorios pertenecen a los contenedores: no tocarlos.
for d in mqtt-broker database backend-api frontend-dashboard; do
  if [ -e "$S/$d" ] && [ ! -w "$S/$d" ]; then
    echo "[secrets] Ya generados y con permisos aplicados (secrets/$d no es escribible). Nada que hacer."
    echo "          Para regenerarlos: sudo make clean-secrets && make secrets && sudo make perms"
    exit 0
  fi
done
mkdir -p "$S"/{database,backend-api,devices,keycloak,notifier}

rand_pw() { openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c 40; }
put() {  # put <archivo> <valor>  (no sobrescribe salvo FORCE=1)
  [ -f "$1" ] && [ "$FORCE" != 1 ] && return 0
  printf '%s' "$2" > "$1"; chmod 0600 "$1"
}

put "$S/database/postgres_password"         "$(rand_pw)"
put "$S/database/telemetry_writer_password" "$(rand_pw)"
put "$S/database/dashboard_reader_password" "$(rand_pw)"
put "$S/keycloak/demo_password" "$(rand_pw)"
# Copias para el backend (mismo valor, archivo distinto por SELinux :Z)
put "$S/backend-api/db_writer_password" "$(cat "$S/database/telemetry_writer_password")"
put "$S/backend-api/db_reader_password" "$(cat "$S/database/dashboard_reader_password")"
[ "$FORCE" = 1 ] && cp "$S/database/telemetry_writer_password" "$S/backend-api/db_writer_password" \
                 && cp "$S/database/dashboard_reader_password" "$S/backend-api/db_reader_password"

# Claves HMAC-SHA256 (32 bytes) por autobús
json="{"; sep=""
for bus in $BUS_IDS; do
  mkdir -p "$S/devices/$bus"
  put "$S/devices/$bus/hmac.key" "$(openssl rand -hex 32)"
  json+="$sep\"$bus\":\"$(cat "$S/devices/$bus/hmac.key")\""; sep=","
done
printf '%s}' "$json" > "$S/backend-api/device_keys.json"; chmod 0600 "$S/backend-api/device_keys.json"

echo "[secrets] listo. Ejecuta ahora: sudo make perms"
