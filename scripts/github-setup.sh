#!/usr/bin/env bash
# Configura el repositorio en GitHub: ajustes, seguridad, protección de ramas, etiquetas,
# milestones y backlog inicial. Idempotente: se puede ejecutar varias veces.
#
# Requiere: gh autenticado (gh auth login) con permisos de admin sobre el repo.
# Uso:      REPO=usuario/volvo-telematica ./scripts/github-setup.sh
set -uo pipefail

REPO="${REPO:-emilianovago99/volvo-telematica}"
REQUIRED_CHECKS=(backend edge secret-scan)   # agregar frontend e infra cuando estén en verde
ok()   { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*"; }
step() { printf '\n\033[1m== %s\033[0m\n' "$*"; }

gh auth status >/dev/null 2>&1 || { echo "Primero: gh auth login"; exit 1; }
gh repo view "$REPO" >/dev/null || { echo "No encuentro $REPO"; exit 1; }

# ------------------------------------------------------------------ Ajustes del repo
step "Ajustes del repositorio"
gh repo edit "$REPO" \
  --default-branch develop \
  --enable-squash-merge --disable-merge-commit --disable-rebase-merge \
  --delete-branch-on-merge --enable-wiki=false --enable-projects \
  && ok "rama por defecto = develop, solo squash merge, borrar rama al fusionar"

# ------------------------------------------------------------------ Seguridad
step "Funciones de seguridad"
gh api -X PUT "repos/$REPO/vulnerability-alerts" --silent && ok "Alertas de Dependabot" \
  || warn "No se pudieron activar alertas de vulnerabilidades"
gh api -X PUT "repos/$REPO/automated-security-fixes" --silent && ok "Parches de seguridad automáticos" \
  || warn "No se pudieron activar parches automáticos"
gh api -X PATCH "repos/$REPO" --silent --input - <<'JSON' && ok "Secret scanning + push protection" \
  || warn "Secret scanning no disponible (en repos privados requiere GitHub Advanced Security; gitleaks en CI lo cubre)"
{"security_and_analysis":{"secret_scanning":{"status":"enabled"},"secret_scanning_push_protection":{"status":"enabled"}}}
JSON

# ------------------------------------------------------------------ Protección de ramas
step "Protección de ramas"
# Política actual (relajada para agilizar el reto):
#   - Los checks de CI (REQUIRED_CHECKS) se ejecutan en cada PR pero NO bloquean el merge.
#   - develop: push directo permitido (sin PR ni aprobaciones); solo se impide force-push y borrado.
#   - main:    sigue requiriendo PR con 1 aprobación (los admins pueden saltarla: enforce_admins=false).
# Para volver a exigir CI, cambia "required_status_checks": null por
#   { "strict": true, "contexts": ["backend","edge","secret-scan"] }
protect_main() {
  gh api -X PUT "repos/$REPO/branches/main/protection" --silent --input - <<'JSON'
{
  "required_status_checks": null,
  "enforce_admins": false,
  "required_pull_request_reviews": {
    "required_approving_review_count": 1,
checks_json=$(printf '"%s",' "${REQUIRED_CHECKS[@]}"); checks_json="[${checks_json%,}]"
protect() {  # protect <rama> <aprobaciones>
  gh api -X PUT "repos/$REPO/branches/$1/protection" --silent --input - <<JSON
{
  "required_status_checks": { "strict": true, "contexts": $checks_json },
  "enforce_admins": false,
  "required_pull_request_reviews": {
    "required_approving_review_count": $2,
    "dismiss_stale_reviews": true,
    "require_code_owner_reviews": false
  },
  "restrictions": null,
  "required_linear_history": true,
  "allow_force_pushes": false,
  "allow_deletions": false,
  "required_conversation_resolution": true
}
JSON
}
protect_develop() {
  gh api -X PUT "repos/$REPO/branches/develop/protection" --silent --input - <<'JSON'
{
  "required_status_checks": null,
  "enforce_admins": false,
  "required_pull_request_reviews": null,
  "restrictions": null,
  "required_linear_history": false,
  "allow_force_pushes": false,
  "allow_deletions": false
}
JSON
}
apply_protection() {  # apply_protection <rama> <función> <descripción>
  if "$2" 2>/tmp/gh-protect.err; then
    ok "$1: $3"
  else
    warn "$1: $(head -c 200 /tmp/gh-protect.err)"
    grep -qi "upgrade\|pro" /tmp/gh-protect.err && \
      warn "En cuentas Free, la protección de ramas en repos PRIVADOS requiere GitHub Pro (gratis con GitHub Student Developer Pack) o hacer el repo público."
  fi
}
apply_protection main    protect_main    "PR obligatorio + 1 aprobación; CI informativo (no bloquea); sin force-push ni borrado"
apply_protection develop protect_develop "push directo permitido; CI informativo (no bloquea); sin force-push ni borrado"
for b in main develop; do
  if protect "$b" 1 2>/tmp/gh-protect.err; then
    ok "$b: PR obligatorio + 1 aprobación + CI (${REQUIRED_CHECKS[*]}) + sin force-push ni borrado"
  else
    warn "$b: $(head -c 200 /tmp/gh-protect.err)"
    grep -qi "upgrade\|pro" /tmp/gh-protect.err && \
      warn "En cuentas Free, la protección de ramas en repos PRIVADOS requiere GitHub Pro (gratis con GitHub Student Developer Pack) o hacer el repo público."
  fi
done

# ------------------------------------------------------------------ Etiquetas
step "Etiquetas"
label() { gh label create "$1" --repo "$REPO" --color "$2" --description "$3" --force >/dev/null && ok "$1"; }
label "area:edge"        "0e8a16" "Arduino UNO Q / sensores"
label "area:backend"     "1d76db" "FastAPI / MQTT / BD"
label "area:frontend"    "5319e7" "Dashboard React"
label "area:infra"       "fbca04" "Docker / Rocky Linux / broker"
label "area:docs"        "c5def5" "Entregables documentales"
label "seguridad"        "b60205" "Control o hallazgo de ciberseguridad"
label "tarea"            "ededed" "Trabajo planificado"
label "dependencies"     "0366d6" "Actualizaciones de dependencias"

# ------------------------------------------------------------------ Milestones
step "Milestones"
declare -A MS_DESC=(
  ["M1 Extremo a extremo"]="Un bus real/simulado llega validado hasta la BD y el dashboard"
  ["M2 Dashboard"]="Tiempo real, tendencias, alertas y bitácora de seguridad"
  ["M3 Endurecimiento y evidencias"]="Controles pendientes y ejecución del plan de validación"
  ["M4 Entrega"]="Documentación final y demo"
)
existing_ms=$(gh api "repos/$REPO/milestones?state=all&per_page=100" --jq '.[].title')
for t in "M1 Extremo a extremo" "M2 Dashboard" "M3 Endurecimiento y evidencias" "M4 Entrega"; do
  if grep -qxF "$t" <<<"$existing_ms"; then ok "$t (ya existía)"
  else gh api "repos/$REPO/milestones" -f title="$t" -f description="${MS_DESC[$t]}" --silent && ok "$t"; fi
done

# ------------------------------------------------------------------ Backlog
step "Backlog (issues)"
existing_issues=$(gh issue list --repo "$REPO" --state all --limit 500 --json title --jq '.[].title')
issue() {  # issue <milestone> <labels> <título> <cuerpo>
  if grep -qxF "$3" <<<"$existing_issues"; then ok "(ya existía) $3"; return; fi
  gh issue create --repo "$REPO" --milestone "$1" --label "$2" --title "$3" --body "$4" >/dev/null && ok "$3"
}

issue "M1 Extremo a extremo" "area:edge,tarea" "Edge: leer los 4 sensores desde el MCU STM32" \
"Implementar \`McuBridgeSensors\` en \`edge-device/volvo_edge/sensors.py\`.

**Criterios de aceptación**
- [ ] Lectura de DS18B20, ultrasónico, reed switch y BH1750 desde el MCU
- [ ] Valores dentro de los rangos de \`shared/contracts/telemetry.schema.json\`
- [ ] Ningún cable al CAN/OBD (evidencia fotográfica para A1 del plan de validación)"

issue "M1 Extremo a extremo" "area:edge,seguridad,tarea" "Edge: sincronización horaria (NTP) al arranque" \
"Sin hora correcta el backend rechaza todo como \`fuera_de_ventana\` (±30 s).
- [ ] chrony/systemd-timesyncd configurado
- [ ] El publicador espera \`time-sync.target\` y no publica si el reloj no está sincronizado"

issue "M1 Extremo a extremo" "area:backend,tarea" "Backend: implementar repository.py (inserts)" \
"Implementar \`insert_telemetry\`, \`insert_alert\`, \`insert_security_event\` en \`backend-api/app/db/repository.py\` con el pool \`writer\`.
- [ ] Violación de \`UNIQUE(bus_id, seq)\` se registra como \`replay_seq\`
- [ ] Tests con BD efímera"

issue "M1 Extremo a extremo" "area:backend,seguridad,tarea" "Backend: conectar BD en lifespan y sembrar ReplayGuard" \
"- [ ] \`Database.connect\` en \`lifespan\` (\`app/main.py\`)
- [ ] \`load_last_seq_per_bus\` con el pool \`reader\` → \`ReplayGuard.seed\`
- [ ] Caso C4 del plan de validación: tras reiniciar el backend, un replay sigue rechazado
- [ ] \`guard.commit\` solo después de persistir"

issue "M1 Extremo a extremo" "area:infra,tarea" "Infra: despliegue en Rocky Linux" \
"- [ ] Docker instalado, SELinux \`Enforcing\`
- [ ] firewalld: solo 443 y 8883 (revisar zona \`docker\`)
- [ ] Volumen de PostgreSQL sobre LUKS
- [ ] \`make secrets && sudo make perms && make up\` sin errores"

issue "M1 Extremo a extremo" "area:frontend,area:infra,tarea" "Frontend: generar y versionar package-lock.json" \
"Ejecutar \`npm install\` en \`frontend-dashboard/\`, commitear \`package-lock.json\` y verificar \`npm run build\`. Después agregar \`frontend\` e \`infra\` a los checks obligatorios en \`scripts/github-setup.sh\`."

issue "M2 Dashboard" "area:backend,tarea" "Backend: reglas de alertas de carrocería" \
"Implementar \`app/alerts/rules.py\` con los umbrales de \`Thresholds\`.
- [ ] A/C fuera de rango, nivel de WC bajo, iluminación baja
- [ ] Regla con estado: puerta del WC abierta > N s
- [ ] Persistir y emitir por WS \`{type: alert}\`"

issue "M2 Dashboard" "area:backend,tarea" "Backend: endpoints REST de tendencias, alertas y bitácora" \
"\`GET /api/buses\`, \`/api/buses/{bus_id}/telemetry?desde&hasta&limite\`, \`/api/alerts\`, \`/api/security-events\` con el pool \`reader\`. Paginación y límites máximos obligatorios."

issue "M2 Dashboard" "area:frontend,tarea" "Frontend: gemelo digital 3D del autobús" \
"Reemplazar el placeholder de \`BusTwin3D.tsx\`: carrocería esquemática low-poly con zonas A/C, WC e iluminación coloreadas según el estado de los sensores y las alertas."

issue "M2 Dashboard" "area:frontend,tarea" "Frontend: gráficas de tendencias (Recharts)" \
"Una gráfica por variable con históricos desde \`/api\` + datos en vivo desde \`/ws/live\`."

issue "M2 Dashboard" "area:frontend,seguridad,tarea" "Frontend: paneles de alertas y bitácora de ciberseguridad" \
"Listas en tiempo real con filtro por severidad y bus. Mostrar el código de rechazo (\`firma_invalida\`, \`replay_seq\`, ...)."

issue "M3 Endurecimiento y evidencias" "area:backend,area:frontend,seguridad,tarea" "Seguridad: autenticación de operadores (API + WebSocket)" \
"Amenaza T15 del modelo. Sesión/JWT para \`/api\` y token al abrir \`/ws/live\`. Roles mínimos: operador (lectura) y admin."

issue "M3 Endurecimiento y evidencias" "area:infra,seguridad,tarea" "Seguridad: CRL en Mosquitto y procedimiento de revocación" \
"Amenaza T14. Habilitar \`crlfile\`, script para revocar el certificado de un bus y rotar su clave HMAC. Documentar el procedimiento."

issue "M3 Endurecimiento y evidencias" "area:edge,tarea" "Edge: buffer local store-and-forward" \
"Guardar lecturas cifradas cuando no hay conectividad y reenviarlas en orden al reconectar (respetando la ventana de 30 s → definir estrategia)."

issue "M3 Endurecimiento y evidencias" "area:edge,area:infra,tarea" "Edge: instalación con systemd y usuario dedicado" \
"Usuario \`volvo-edge\`, \`/etc/volvo-edge\` con permisos 0750/0440, unit \`edge-device/systemd/volvo-edge.service\` y \`DeviceAllow\` ajustado al puente MCU real."

issue "M3 Endurecimiento y evidencias" "area:infra,seguridad,tarea" "Ejecutar plan de validación y guardar evidencias" \
"Ejecutar todos los casos de \`docs/plan-validacion.md\` (A1–A4, B1–B15, C1–C6) y guardar capturas/logs en \`docs/evidencias/\`."

issue "M4 Entrega" "area:docs,tarea" "Documentación final del reto" \
"Exportar diagrama de arquitectura, modelo de amenazas, controles, limitaciones y resultados del plan de validación. Revisar que coincidan con lo implementado."

step "Listo"
echo "  Revisa: https://github.com/$REPO/settings/branches  y  https://github.com/$REPO/issues"
