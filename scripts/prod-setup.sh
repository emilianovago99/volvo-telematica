#!/usr/bin/env bash
# Prepara lo específico del servidor público (después de `make secrets`, antes de `sudo make perms`):
#   - Una contraseña aleatoria POR USUARIO en secrets/keycloak/pw_<usuario> (la demo local usa una compartida).
#   - deploy/realm-prod.json: el realm de demo con esas contraseñas y 2FA (TOTP) obligatorio en el primer acceso.
#   - deploy/acme/: carpeta para los retos de Let's Encrypt.
# Idempotente: no cambia contraseñas que ya existen.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
S="$ROOT/secrets/keycloak"
umask 077
mkdir -p "$S" "$ROOT/deploy/acme"

usuarios=$(python3 -c 'import json,sys; print(" ".join(u["username"] for u in json.load(open(sys.argv[1]))["users"]))' \
  "$ROOT/identity/realm-demo.json")
for u in $usuarios; do
  f="$S/pw_$u"
  if [ ! -s "$f" ]; then
    openssl rand -base64 18 | tr -d '/+=' > "$f"
    echo "[prod] contraseña creada para $u"
  fi
done

python3 - "$ROOT/identity/realm-demo.json" "$ROOT/deploy/realm-prod.json" <<'EOF'
import json, sys
realm = json.load(open(sys.argv[1]))
for u in realm["users"]:
    var = "PW_" + u["username"].upper().replace("-", "_")
    u["credentials"] = [{"type": "password", "value": "${" + var + "}", "temporary": False}]
    u["requiredActions"] = ["CONFIGURE_TOTP"]   # 2FA obligatorio: se configura en el primer inicio de sesión
realm["passwordPolicy"] = "length(12) and notUsername"
json.dump(realm, open(sys.argv[2], "w"), ensure_ascii=False, indent=2)
EOF
chmod 0644 "$ROOT/deploy/realm-prod.json"
chmod 0755 "$ROOT/deploy" "$ROOT/deploy/acme"
echo "[prod] deploy/realm-prod.json listo (contraseña por usuario + 2FA obligatorio)"
echo "[prod] Contraseñas: sudo cat secrets/keycloak/pw_<usuario>  (no compartirlas por canales inseguros)"
