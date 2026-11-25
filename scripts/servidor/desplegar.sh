#!/usr/bin/env bash
# Despliegue continuo: lo ejecuta GitHub Actions (job "deploy" de .github/workflows/ci.yml) al hacer push o
# merge a develop, SOLO si pasaron todos los tests.
#
# La llave SSH de GitHub está atada a este script con un comando forzado (~/.ssh/authorized_keys:
# command="…",restrict): no puede abrir una terminal ni ejecutar otra cosa. GitHub envía por stdin el
# código de ese commit (git archive) y el SHA en SSH_ORIGINAL_COMMAND ("desplegar <sha>").
#
# Instalación (una vez, en el servidor): scripts/servidor/instalar-despliegue.sh. Este archivo se copia a
# ~/bin/volvo-desplegar y NO se actualiza solo con cada despliegue: si lo cambias, reinstálalo a mano.
set -euo pipefail

APP="${VOLVO_APP:-$HOME/volvo-telematica}"
REL="$HOME/volvo-releases"
C=(sudo docker compose -f docker-compose.yml -f docker-compose.prod.yml)
MAX_BYTES=$((60 * 1024 * 1024))

log() { printf '[deploy %s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }
falla() { log "ERROR: $*"; exit 1; }

# ---- Petición: solo "desplegar <sha de 40 hex>"
read -r ACCION SHA EXTRA <<<"${SSH_ORIGINAL_COMMAND:-}" || true
[ "${ACCION:-}" = "desplegar" ] && [[ "${SHA:-}" =~ ^[0-9a-f]{40}$ ]] && [ -z "${EXTRA:-}" ] \
  || falla "comando no permitido (se espera: desplegar <sha>)"

# ---- Un despliegue a la vez
mkdir -p "$REL"
exec 9>"$REL/.lock"
flock -w 600 9 || falla "otro despliegue sigue en curso"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# ---- Recibir y revisar el paquete (tamaño, rutas y que no traiga secretos)
head -c $((MAX_BYTES + 1)) > "$TMP/release.tgz"
[ "$(stat -c %s "$TMP/release.tgz")" -le "$MAX_BYTES" ] || falla "paquete demasiado grande"
tar -tzf "$TMP/release.tgz" > "$TMP/lista" || falla "paquete inválido"
if grep -qE '(^/|(^|/)\.\.(/|$))' "$TMP/lista"; then falla "rutas no permitidas en el paquete"; fi
# De secrets/ solo se aceptan los dos archivos versionados (README.md y .gitkeep).
if grep -E '^(\./)?secrets/.' "$TMP/lista" | grep -vqxE '(\./)?secrets/(README\.md|\.gitkeep)'; then
  falla "el paquete trae archivos dentro de secrets/"
fi
if grep -qE '^(\./)?(deploy/.|\.env$)' "$TMP/lista"; then falla "el paquete trae deploy/ o .env"; fi
log "commit $SHA ($(wc -l < "$TMP/lista") archivos)"

cd "$APP"

# ---- Respaldo del código actual (para volver atrás si algo falla). Nunca incluye secretos ni datos.
tar -czf "$REL/anterior.tgz" --exclude=./secrets --exclude=./deploy --exclude=./.env .
ANTERIOR="$(cat "$REL/actual" 2>/dev/null || echo desconocido)"

# Deja el código EXACTAMENTE como el paquete: extrae y borra los archivos que ya no vienen en él (si no, un
# archivo eliminado del repo se quedaría en el servidor y podría romper la compilación). Nunca toca secrets/,
# deploy/ ni .env (secretos, certificados y estado del servidor).
sincronizar() {
  local paquete="$1" esperados="$TMP/esperados" presentes="$TMP/presentes"
  tar -tzf "$paquete" | sed 's#^\./##; /\/$/d; /^$/d' | sort -u > "$esperados"
  tar -xzf "$paquete" -C "$APP"
  # -prune: no entra a secrets/ ni deploy/ (sus carpetas son de los usuarios de los contenedores).
  (cd "$APP" && find . \( -path ./secrets -o -path ./deploy \) -prune -o -type f -not -name '.env' -printf '%P\n') \
    | sort -u > "$presentes"
  local sobran
  sobran="$(comm -23 "$presentes" "$esperados")"
  if [ -n "$sobran" ]; then
    log "Borrando $(wc -l <<<"$sobran") archivo(s) que ya no están en el repo"
    while IFS= read -r f; do
      [ -n "$f" ] && rm -f -- "$APP/$f"
    done <<<"$sobran"
    (cd "$APP" && find . \( -path ./secrets -o -path ./deploy \) -prune -o -mindepth 1 -type d -empty -print0 \
      | xargs -0 -r rmdir 2>/dev/null) || true
  fi
}

verificar() {
  local ok=""
  for _ in $(seq 1 60); do
    if curl -skf -o /dev/null https://localhost/api/health \
      && curl -skf -o /dev/null https://localhost/ \
      && curl -skf -o /dev/null https://localhost/identity/realms/volvo-demo/.well-known/openid-configuration; then
      ok=1; break
    fi
    sleep 3
  done
  [ -n "$ok" ]
}

aplicar() {
  sudo ./scripts/prod-setup.sh >/dev/null || { log "Falló prod-setup.sh"; return 1; }
  # SQL: solo los scripts idempotentes (init/04 en adelante y migrations/). Ver docs/despliegue-oracle.md.
  shopt -s nullglob
  for f in database/init/0[4-9]*.sql database/migrations/*.sql; do
    log "SQL $f"
    if ! "${C[@]}" exec -T database psql -q -v ON_ERROR_STOP=1 -U volvo_admin -d volvo_telemetry \
        < "$f" > "$TMP/sql.log" 2>&1; then
      grep -v "already exists, skipping" "$TMP/sql.log" || true
      log "Falló $f"
      return 1
    fi
  done
  log "Construyendo y levantando servicios (solo se recrean los que cambiaron)…"
  if ! "${C[@]}" up -d --build --remove-orphans > "$TMP/up.log" 2>&1; then
    tail -40 "$TMP/up.log"
    return 1
  fi
  grep -E "Recreat|Creat|Built" "$TMP/up.log" | tail -15 || true
}

sincronizar "$TMP/release.tgz"
if aplicar && verificar; then
  echo "$SHA" > "$REL/actual"
  log "OK: en línea el commit $SHA (antes: $ANTERIOR)"
  "${C[@]}" ps --format '{{.Service}}: {{.Status}}'
  exit 0
fi

# ---- Algo falló: volver a la versión anterior
log "La verificación falló. Últimos logs:"
"${C[@]}" logs --tail=30 backend-api frontend-dashboard 2>&1 | tail -40 || true
log "Restaurando la versión anterior ($ANTERIOR)…"
sincronizar "$REL/anterior.tgz"
aplicar || true
if verificar; then log "Versión anterior restaurada y en línea."; else log "¡La versión anterior TAMPOCO responde! Revisar a mano."; fi
falla "despliegue de $SHA rechazado"
