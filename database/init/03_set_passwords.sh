#!/usr/bin/env bash
# 03_set_passwords.sh — Habilita LOGIN en los roles leyendo contraseñas desde archivos de secreto
# (nunca desde variables de entorno ni desde el repositorio).
set -euo pipefail

SECRETS_DIR=/run/secrets/db
writer_pw="$(< "${SECRETS_DIR}/telemetry_writer_password")"
reader_pw="$(< "${SECRETS_DIR}/dashboard_reader_password")"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
     -v writer_pw="$writer_pw" -v reader_pw="$reader_pw" <<'EOSQL'
ALTER ROLE telemetry_writer WITH LOGIN PASSWORD :'writer_pw';
ALTER ROLE dashboard_reader WITH LOGIN PASSWORD :'reader_pw';
EOSQL
