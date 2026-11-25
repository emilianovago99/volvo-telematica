#!/usr/bin/env bash
# Asigna a cada subdirectorio de secrets/ el UID del proceso que lo lee dentro del contenedor.
# Necesario porque los contenedores corren sin root y sin CAP_DAC_OVERRIDE (cap_drop: ALL).
# Requiere sudo. Para Docker rootless/Podman, ajustar los UID al mapeo de subuid.
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "Ejecutar con sudo"; exit 1; }

S="$(cd "$(dirname "$0")/.." && pwd)/secrets"
declare -A OWNER=(
  [mqtt-broker]=1883        # eclipse-mosquitto
  [database]=70             # postgres:16-alpine
  [backend-api]=10001       # Dockerfile del backend
  [frontend-dashboard]=101  # nginx-unprivileged
  [keycloak]=1000           # imagen oficial Keycloak
  [notifier]=10002          # Dockerfile del notifier (smtp_password, opcional)
)
for svc in "${!OWNER[@]}"; do
  uid="${OWNER[$svc]}"
  mkdir -p "$S/$svc"
  chown -R "$uid:$uid" "$S/$svc"
  chmod 0500 "$S/$svc"
  find "$S/$svc" -type f -exec chmod 0400 {} +
  echo "[perms] $svc -> uid $uid"
done
chmod 0700 "$S/pki"
