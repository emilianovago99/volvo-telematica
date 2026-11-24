#!/usr/bin/env bash
# Instala (o actualiza) el despliegue continuo en el servidor. Uso, en el servidor:
#
#   ./scripts/servidor/instalar-despliegue.sh "ssh-ed25519 AAAA… github-deploy"
#
# - Copia scripts/servidor/desplegar.sh a ~/bin/volvo-desplegar.
# - Autoriza la llave pública de GitHub SOLO para ese comando (command="…",restrict): sin terminal, sin
#   túneles, sin reenvío de agente. Si la llave ya estaba, se reemplaza su línea.
set -euo pipefail

LLAVE="${1:?uso: instalar-despliegue.sh \"<llave pública ssh-ed25519 …>\"}"
[[ "$LLAVE" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+(\ .*)?$ ]] || { echo "Se espera una llave pública ssh-ed25519"; exit 1; }

DIR="$(cd "$(dirname "$0")" && pwd)"
install -d -m 0755 "$HOME/bin"
install -m 0755 "$DIR/desplegar.sh" "$HOME/bin/volvo-desplegar"

AK="$HOME/.ssh/authorized_keys"
install -d -m 0700 "$HOME/.ssh"
touch "$AK" && chmod 600 "$AK"
CUERPO="$(awk '{print $2}' <<<"$LLAVE")"
grep -v -F "$CUERPO" "$AK" > "$AK.tmp" || true
printf 'command="%s/bin/volvo-desplegar",restrict %s\n' "$HOME" "$LLAVE" >> "$AK.tmp"
mv "$AK.tmp" "$AK"
chmod 600 "$AK"
echo "[deploy] Instalado: ~/bin/volvo-desplegar; llave autorizada solo para desplegar."
