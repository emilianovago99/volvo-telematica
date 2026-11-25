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

## Despliegue continuo (GitHub Actions)

Cada **push o merge a `develop`** actualiza el servidor, **solo si pasan todos los trabajos del CI** (backend,
edge, frontend, infra y escaneo de secretos). Los PR abiertos solo corren el CI; despliegan al hacer merge.
`main` no despliega (hay un solo servidor).

```
push/merge a develop → CI (5 trabajos) → job "deploy" → git archive del commit → SSH → ~/bin/volvo-desplegar
                                                        → SQL idempotente → compose up --build → verificación
                                                        → si falla: restaura la versión anterior y el job falla
```

Seguridad:
- La llave de GitHub (`DEPLOY_SSH_KEY`) **no es** `maestro.key`. En el servidor está atada a un comando forzado
  (`command="~/bin/volvo-desplegar",restrict`): no puede abrir terminal, ejecutar otros comandos ni hacer túneles.
- `DEPLOY_KNOWN_HOSTS` fija la huella del servidor: si alguien lo suplanta, GitHub no se conecta.
- El paquete solo trae archivos versionados; se rechaza si incluye algo de `secrets/`, `deploy/` o `.env`.
  Secretos, 2FA y datos nunca se tocan.
- Un despliegue a la vez (`concurrency` en GitHub y `flock` en el servidor).

Configuración (una vez):
1. En el servidor: `scripts/servidor/instalar-despliegue.sh "<llave pública>"`.
2. En GitHub → *Settings → Secrets and variables → Actions → New repository secret*:
   `DEPLOY_SSH_KEY` (llave privada completa) y `DEPLOY_KNOWN_HOSTS` (`ssh-keyscan telematica.predictaitl.me`).

Reglas para que el despliegue automático funcione:
- **SQL nuevo siempre idempotente** (`CREATE TABLE IF NOT EXISTS`, `ON CONFLICT`…), en `database/init/04+` o en
  `database/migrations/`: se ejecuta en cada despliegue.
- Cambios en `identity/realm-demo.json` **no** se aplican solos (el realm no se reimporta para conservar los 2FA).
- Si cambias `scripts/servidor/desplegar.sh`, reinstálalo en el servidor (paso 1): no se actualiza solo.
- El código del servidor queda **idéntico** al commit: los archivos borrados del repo también se borran allá
  (nunca `secrets/`, `deploy/` ni `.env`). La vuelta atrás usa el mismo mecanismo.

Ver qué versión está en línea: `ssh -i maestro.key ubuntu@138.2.215.237 cat volvo-releases/actual`.

## Actualizar a mano

```bash
# PC → servidor (mismo comando de copia del paso 2), luego en el servidor:
cd ~/volvo-telematica && sudo docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

Cambios de esquema: `init/` solo corre con la BD vacía; aplicar los `.sql` nuevos a mano (ver ejecucion-local.md §7).

## Acceso por correo e invitaciones (Keycloak)

La configuración del realm permite iniciar sesión con correo y requiere verificarlo en una instalación nueva.
El SMTP de Keycloak es independiente del SMTP del servicio `notifier`, que solo envía alertas críticas.

Para Brevo:

1. Verifica `telematica.predictaitl.me` en Brevo y configura los registros DNS SPF/DKIM que indique el proveedor.
   Verifica también el remitente que usarás, por ejemplo `cuentas@telematica.predictaitl.me`.
2. En el `.env` del servidor, configura `KEYCLOAK_SMTP_HOST=smtp-relay.brevo.com`, `KEYCLOAK_SMTP_PORT=587`,
   `KEYCLOAK_SMTP_USER` con el login SMTP de Brevo y `KEYCLOAK_SMTP_FROM` con el remitente verificado.
   No reutilices `SMTP_*`: esos parámetros pertenecen al notifier.
3. Guarda la clave SMTP de Brevo (no la clave de API) en `secrets/keycloak/smtp_password` sin añadirla al repo
   ni a `.env`, y aplica permisos:

   ```bash
   cd ~/volvo-telematica
   read -rs -p "Clave SMTP de Brevo: " P; echo
   printf '%s' "$P" | sudo tee secrets/keycloak/smtp_password >/dev/null
   unset P
   sudo make perms
   ```

4. En una instalación nueva, la importación inicial toma estos valores del entorno y configura el correo del
   realm. En un realm que ya existe, el import no sobrescribe la configuración: en la consola de Keycloak abre
   **Realm settings → Login** y habilita **Login with email** y **Email as username**; luego abre
   **Realm settings → Email**, configura los mismos datos SMTP y usa **Test connection** para validarlos.

Para dar de alta a una persona, un administrador crea el usuario en Keycloak con su correo real, lo agrega al
grupo que corresponda y selecciona las acciones requeridas **Verify email**, **Update password** y
**Configure OTP**. Después envía esas acciones por correo desde el menú de acciones del usuario. La persona
verifica su dirección, define su contraseña y configura el segundo factor. La autoinscripción permanece
deshabilitada.

Si el usuario necesita alcance de empresa/unidades en el dashboard, agrega su **ID de usuario de Keycloak** (no
el correo) a `backend-api/config/assignments.json`; por ejemplo, para un responsable de Omnibus:
`"<id>": {"empresa": "omnibus"}`. Reinicia `backend-api` para cargar el archivo actualizado.

## Limitaciones conocidas

- Keycloak corre en modo `start-dev` con H2: suficiente para la demo; para producción real, `kc.sh start` con
  PostgreSQL propio.
- Sin WAF ni monitoreo externo. Revisar `docker compose logs` y la bitácora de ciberseguridad del dashboard.
