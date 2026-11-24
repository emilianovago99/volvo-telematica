#!/usr/bin/env bash
# Genera una PKI de DESARROLLO (CA propia, ECDSA P-256) para mTLS MQTT y HTTPS.
# En producción: CA offline / HSM, rotación y CRL. Idempotente: no sobrescribe (FORCE=1 para regenerar).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
S="$ROOT/secrets"
[ -f "$ROOT/.env" ] && set -a && . "$ROOT/.env" && set +a
PUBLIC_HOST="${PUBLIC_HOST:-localhost}"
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

mkdir -p "$S"/{pki,mqtt-broker,backend-api,frontend-dashboard,database,devices}
cd "$S/pki"

if [ ! -f ca.key ] || [ "$FORCE" = 1 ]; then
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -sha256 -days 825 \
    -keyout ca.key -out ca.crt -subj "/O=Volvo Telematica HackaTec/CN=Volvo Telematica Dev CA" \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
    -addext "keyUsage=critical,keyCertSign,cRLSign"
  echo "[pki] CA creada"
fi

# issue <nombre> <CN> <serverAuth|clientAuth> [SAN]
issue() {
  local name="$1" cn="$2" eku="$3" san="${4:-}"
  [ -f "$name.crt" ] && [ "$FORCE" != 1 ] && return 0
  openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
    -keyout "$name.key" -out "$name.csr" -subj "/O=Volvo Telematica HackaTec/CN=$cn"
  {
    echo "basicConstraints=critical,CA:FALSE"
    echo "keyUsage=critical,digitalSignature"
    echo "extendedKeyUsage=$eku"
    [ -n "$san" ] && echo "subjectAltName=$san"
  } > "$name.ext"
  openssl x509 -req -in "$name.csr" -CA ca.crt -CAkey ca.key -CAcreateserial \
    -days 397 -sha256 -extfile "$name.ext" -out "$name.crt"
  rm -f "$name.csr" "$name.ext"
  echo "[pki] $name ($cn)"
}

san_for() {  # DNS o IP según formato
  if [[ "$1" =~ ^[0-9.]+$ ]]; then echo "IP:$1"; else echo "DNS:$1"; fi
}

issue mqtt-server mqtt-broker serverAuth "DNS:mqtt-broker,$(san_for "$PUBLIC_HOST")"
issue web-server  "$PUBLIC_HOST" serverAuth "$(san_for "$PUBLIC_HOST"),DNS:localhost"
issue backend-api backend-api clientAuth
for bus in $BUS_IDS; do issue "device-$bus" "$bus" clientAuth; done

# Distribución: una copia por servicio (SELinux :Z es privado por contenedor)
install -m 0644 ca.crt          "$S/mqtt-broker/ca.crt"
install -m 0644 mqtt-server.crt "$S/mqtt-broker/server.crt"
install -m 0600 mqtt-server.key "$S/mqtt-broker/server.key"
install -m 0644 ca.crt          "$S/backend-api/ca.crt"
install -m 0644 backend-api.crt "$S/backend-api/client.crt"
install -m 0600 backend-api.key "$S/backend-api/client.key"
install -m 0644 web-server.crt  "$S/frontend-dashboard/server.crt"
install -m 0600 web-server.key  "$S/frontend-dashboard/server.key"
for bus in $BUS_IDS; do
  d="$S/devices/$bus"; mkdir -p "$d"
  install -m 0644 ca.crt            "$d/ca.crt"
  install -m 0644 "device-$bus.crt" "$d/client.crt"
  install -m 0600 "device-$bus.key" "$d/client.key"
done
echo "[pki] listo. La clave de la CA permanece en secrets/pki/ca.key — no copiarla a ningún servicio."
