# Ejecución local (Fedora / Rocky Linux)

Levanta los 4 servicios en tu máquina y simula un autobús sin hardware.

> Estado actual del esqueleto: los datos fluyen **bus → broker → backend → dashboard en vivo** y los ataques
> aparecen en la bitácora. La persistencia en PostgreSQL, las alertas y las gráficas aún son `TODO`
> (ver issues del milestone M1/M2).

## 0. Requisitos (una sola vez)

Ejecutar en una terminal **del sistema**, no en la de VS Code Flatpak.

```bash
# Docker Engine oficial (Fedora). En Rocky Linux usar el repo .../linux/rhel/docker-ce.repo
sudo dnf -y install dnf-plugins-core
sudo dnf config-manager addrepo --from-repofile=https://download.docker.com/linux/fedora/docker-ce.repo
sudo dnf -y install docker-ce docker-ce-cli containerd.io docker-compose-plugin
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"     # cerrar sesión y volver a entrar para que aplique

# Herramientas para el simulador y pruebas de ataque
sudo dnf -y install python3 make openssl mosquitto
```

Comprobar: `docker compose version` y `getenforce` (debe decir `Enforcing`; el proyecto está hecho para eso).

> **Podman** no está soportado tal cual: en modo rootless los UID de `scripts/apply-secret-perms.sh` no coinciden.

## 1. Secretos y permisos

```bash
cd ~/Documents/volvo
cp .env.example .env                # PUBLIC_HOST=localhost para desarrollo
make secrets                        # CA, certificados, contraseñas y claves HMAC en ./secrets
sudo make perms                     # dueño = UID de cada contenedor
```

`sudo make perms` deja `secrets/<servicio>/` legible solo por el contenedor. Para **regenerar** secretos:
`sudo rm -rf secrets/{pki,mqtt-broker,database,backend-api,frontend-dashboard,devices}` y repetir el paso 1.
Si cambias contraseñas de BD también borra el volumen: `docker compose down -v`.

## 2. Levantar los servicios

```bash
make up         # docker compose up -d --build   (la primera vez tarda: compila el frontend)
make ps         # los 4 servicios deben estar "running"/"healthy"
make logs       # Ctrl+C para salir
```

## 3. Simular un autobús

En otra terminal:

```bash
cd ~/Documents/volvo/edge-device
python3 -m venv .venv && . .venv/bin/activate && pip install -r requirements.txt
EDGE_CRED_DIR=../secrets/devices/VOLVO-9800-01 EDGE_STATE_DIR=./state \
EDGE_BROKER_HOST=localhost python -m volvo_edge.publisher
```

Publica una lectura firmada cada 5 s (`EDGE_INTERVAL_S`). El `seq` se guarda en `edge-device/state/`.

## 4. Abrir el dashboard

Abre <https://localhost>. El certificado es de una CA de desarrollo, así que el navegador avisará. Para no ver el
aviso, importa `secrets/pki/ca.crt` (Firefox: *Ajustes → Privacidad y seguridad → Certificados → Ver certificados →
Autoridades → Importar*).

Deberías ver `WebSocket: en_linea` y el panel **Tiempo real** actualizándose.

## 5. Probar los controles de seguridad

```bash
cd ~/Documents/volvo
D=secrets/devices/VOLVO-9800-01
SIG=$(printf '0%.0s' {1..64})

# a) Firma falsa -> evento "firma_invalida" en la bitácora del dashboard
mosquitto_pub -h localhost -p 8883 --cafile $D/ca.crt --cert $D/client.crt --key $D/client.key \
  -t volvo/buses/VOLVO-9800-01/telemetry \
  -m "{\"bus_id\":\"VOLVO-9800-01\",\"seq\":999999,\"timestamp\":\"2026-11-24T00:00:00Z\",\"nonce\":\"deadbeef\",\"signature\":\"$SIG\",\"sensores\":{\"ac_temp_c\":21.5,\"wc_nivel_pct\":80,\"wc_puerta_abierta\":false,\"luz_interior_lux\":420}}"

# b) Sin certificado cliente -> el broker rechaza el handshake TLS
mosquitto_pub -h localhost -p 8883 --cafile $D/ca.crt -t x -m y

# c) Publicar en el tópico de otro bus -> el ACL lo descarta (ver: docker compose logs mqtt-broker)
mosquitto_pub -h localhost -p 8883 --cafile $D/ca.crt --cert $D/client.crt --key $D/client.key \
  -t volvo/buses/OTRO-BUS/telemetry -m '{}'

# d) La base de datos NO es accesible desde el host
nc -zv localhost 5432     # debe fallar
```

## 6. Desarrollo sin contenedores

```bash
# Tests y lint de Python
python3 -m venv .venv && . .venv/bin/activate
pip install -r backend-api/requirements-dev.txt
make test lint

# Frontend con recarga en caliente (requiere Node 22: sudo dnf install nodejs)
cd frontend-dashboard && npm install && npm run dev   # http://localhost:5173 (proxy a :8000)
```

## 7. Apagar

```bash
make down                    # conserva datos
docker compose down -v       # borra también los volúmenes (BD y broker)
```

## Problemas comunes

| Síntoma | Causa / solución |
|---|---|
| `permission denied` al leer certificados en los logs | Falta `sudo make perms` |
| `Error: Permission denied` en `make secrets` | Ya corriste `perms`; ver "regenerar" en el paso 1 |
| Broker rechaza al simulador con `certificate verify failed` | `PUBLIC_HOST` en `.env` no coincide con `EDGE_BROKER_HOST`; regenera la PKI |
| Backend en `unhealthy` | `docker compose logs backend-api`; normalmente secretos faltantes |
| Todos los mensajes son `fuera_de_ventana` | Reloj del equipo desfasado > 30 s (`timedatectl`) |
| Puerto 443 ocupado | Cambia el puerto host en `docker-compose.yml` (`"8443:8443"`) y abre https://localhost:8443 |
