# Despliegue en el servidor público (Oracle Cloud)

Instancia Ubuntu 24.04 con Docker. Dominio: `telematica.predictaitl.me` (registro A en Namecheap → IP pública).

## Qué cambia respecto a la demo local

| | Local | Servidor |
|---|---|---|
| Compose | `docker-compose.yml` | `docker-compose.yml` + `docker-compose.prod.yml` |
| Dashboard | `127.0.0.1:443` | `0.0.0.0:443` y `:80` (Let's Encrypt + redirección a HTTPS) |
| Certificado web | CA de desarrollo | Let's Encrypt (renovación automática) |
| Cuentas | Una contraseña compartida | Contraseña distinta por usuario + **2FA (TOTP) obligatorio** |
| Keycloak | Estado efímero | Volumen `keycloak-data` (2FA y bloqueos persisten) |
| MQTT 8883 | Local | Público, con mTLS (solo dispositivos con certificado de la CA) |

En ambos: bloqueo por fuerza bruta (5 intentos → espera creciente hasta 15 min), consola de administración y realm
`master` de Keycloak inaccesibles desde fuera (404), límites de peticiones en nginx.

## 1. Red (una sola vez)

- **Namecheap → Advanced DNS:** registro `A`, host `telematica`, valor `138.2.215.237`.
- **Oracle Cloud → VCN → Security List (ingress):** TCP `80`, `443` y `8883` desde `0.0.0.0/0`. Nada más.
  Los puertos publicados por Docker no pasan por la cadena INPUT de iptables, así que no hay que tocar iptables.

## 2. Código y secretos

```bash
# Desde tu PC (copia solo archivos del repo; nunca secrets/ ni .env):
git ls-files -co --exclude-standard -z | tar --null -T - -czf - | \
  ssh -i maestro.key ubuntu@138.2.215.237 'mkdir -p ~/volvo-telematica && tar -xzf - -C ~/volvo-telematica'

# En el servidor (primera vez):
cd ~/volvo-telematica
printf 'PUBLIC_HOST=telematica.predictaitl.me\nMQTT_PUBLIC_BIND=0.0.0.0\nLOG_LEVEL=INFO\nTZ=America/Mexico_City\n' > .env
make secrets && ./scripts/prod-setup.sh && sudo make perms
sudo docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

Los secretos se generan **en el servidor** y no salen de él (salvo los del Arduino, ver abajo).

## 3. Certificado HTTPS (cuando el DNS ya apunte al servidor)

```bash
cd ~/volvo-telematica
sudo certbot certonly --webroot -w "$PWD/deploy/acme" -d telematica.predictaitl.me \
  --agree-tos --register-unsafely-without-email --non-interactive \
  --deploy-hook "$PWD/scripts/instalar-certificado.sh"
```

certbot deja un temporizador de systemd que renueva solo; el `--deploy-hook` copia el certificado nuevo al
contenedor y recarga nginx.

## 4. Cuentas

```bash
sudo cat secrets/keycloak/pw_tecnico     # también pw_responsable, pw_chofer, pw_chofer-otro
```

En el primer inicio de sesión cada usuario escanea un QR con Google Authenticator, Microsoft Authenticator,
Aegis, etc. Reparte cada contraseña solo a quien corresponda y por un canal seguro.

## 5. Arduino (dispositivo real)

Copiar al dispositivo `secrets/devices/VOLVO-9800-01/` (`ca.crt`, `client.crt`, `client.key`, `hmac.key`) a
`/etc/volvo-edge/` (ver `edge-device/README.md`) y configurar `EDGE_BROKER_HOST=telematica.predictaitl.me`.
Sin esos archivos el broker rechaza la conexión (mTLS) y el backend rechaza el mensaje (HMAC).

## Actualizar

```bash
# PC → servidor (mismo comando de copia del paso 2), luego en el servidor:
cd ~/volvo-telematica && sudo docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

Cambios de esquema: `init/` solo corre con la BD vacía; aplicar los `.sql` nuevos a mano (ver ejecucion-local.md §7).

## Limitaciones conocidas

- Keycloak corre en modo `start-dev` con H2: suficiente para la demo; para producción real, `kc.sh start` con
  PostgreSQL propio.
- Sin WAF ni monitoreo externo. Revisar `docker compose logs` y la bitácora de ciberseguridad del dashboard.
