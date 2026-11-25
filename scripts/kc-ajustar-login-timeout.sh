#!/usr/bin/env bash
# Cambia el "login timeout" (accessCodeLifespanLogin) del realm volvo-demo YA EXISTENTE en el servidor, sin
# reimportarlo (reimportar borraría los 2FA de los usuarios). Uso, en el servidor:
#
#   sudo ./scripts/kc-ajustar-login-timeout.sh 300      # segundos
#
# Cómo: con Keycloak detenido crea un administrador TEMPORAL (kc.sh bootstrap-admin; contraseña aleatoria que
# no se guarda), levanta Keycloak, aplica el cambio con kcadm y BORRA ese administrador. La consola de
# administración nunca es accesible desde fuera (nginx devuelve 404).
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "Ejecutar con sudo"; exit 1; }

SEG="${1:-300}"
[[ "$SEG" =~ ^[0-9]+$ ]] && [ "$SEG" -ge 60 ] && [ "$SEG" -le 3600 ] || { echo "Segundos entre 60 y 3600"; exit 1; }

cd "$(dirname "$0")/.."
C=(docker compose -f docker-compose.yml -f docker-compose.prod.yml)
PW="$(openssl rand -hex 24)"
USUARIO="tmpadmin-$(openssl rand -hex 3)"
kc() { "${C[@]}" exec -T keycloak /opt/keycloak/bin/kcadm.sh "$@"; }

esperar() {
  for _ in $(seq 1 60); do
    curl -skf -o /dev/null https://localhost/identity/realms/volvo-demo/.well-known/openid-configuration && return 0
    sleep 3
  done
  echo "[kc] Keycloak no respondió a tiempo"; return 1
}

borrado=""
al_salir() {
  if [ -z "$borrado" ]; then
    echo "[kc] ¡OJO! Verifica que no quede el usuario $USUARIO en el realm master (docker compose logs keycloak)."
  fi
}
trap al_salir EXIT

echo "[kc] Deteniendo Keycloak y creando administrador temporal…"
"${C[@]}" stop keycloak >/dev/null 2>&1
"${C[@]}" run --rm --no-deps -T -e "KC_TMP_PW=$PW" --entrypoint /opt/keycloak/bin/kc.sh keycloak \
  --profile=dev bootstrap-admin user --username "$USUARIO" --password:env KC_TMP_PW --no-prompt 2>&1 \
  | grep -iE "created|error|exists" || true

echo "[kc] Levantando Keycloak…"
"${C[@]}" up -d keycloak >/dev/null 2>&1
esperar

kc config credentials --server http://localhost:8080/identity --realm master --user "$USUARIO" --password "$PW" >/dev/null
kc update realms/volvo-demo -s "accessCodeLifespanLogin=$SEG"
echo "[kc] Realm actualizado: $(kc get realms/volvo-demo --fields accessCodeLifespanLogin | tr -d '\n ')"

ID="$(kc get users -r master -q "username=$USUARIO" --fields id --format csv --noquotes | tr -d '\r\n')"
if [ -n "$ID" ]; then
  kc delete "users/$ID" -r master
  borrado=1
  echo "[kc] Administrador temporal borrado"
fi
