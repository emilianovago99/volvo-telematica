# Notificaciones push

Avisos del sistema operativo (como los de WhatsApp Web) cuando una unidad necesita atención, aunque el
dashboard esté cerrado. Estándar Web Push con claves VAPID: sin proveedor pagado y con el contenido cifrado de
extremo a extremo (el servicio push del navegador no puede leerlo).

## Quién recibe qué

| Severidad   | Responsable          | Técnico (Volvo)       | Chofer |
|-------------|----------------------|-----------------------|--------|
| Crítica     | Sí                   | Sí (todas las unidades) | No   |
| Advertencia | Sí (sus unidades)    | No                    | No     |
| Info        | No                   | No                    | No     |

- El alcance es el mismo que el del WebSocket (`backend-api/config/assignments.json`): un responsable solo recibe
  alertas de las unidades de su empresa.
- **El chofer no recibe notificaciones en el celular**: va manejando. Un aviso en cabina (luz, zumbador y botón
  "Enterado" conectados al edge) está en evaluación por el equipo.
- La política vive en `backend-api/app/notifications/policy.py` (`POLITICA`).

## Contenido y anti-spam

- **Contenido mínimo**: `Alerta crítica · VOLVO-9800-02` + texto fijo por tipo ("Salida de emergencia abierta").
  Sin valores de sensores ni nombres: la notificación se ve en la pantalla de bloqueo.
- El motor de alertas emite una sola vez mientras la condición sigue activa; además, la misma alerta (unidad +
  tipo) no se vuelve a notificar antes de **10 minutos** aunque la condición oscile.
- Las críticas se quedan en pantalla hasta que el usuario las atiende (`requireInteraction`). La misma alerta
  reemplaza a la anterior en lugar de acumularse (`tag`).

## Arquitectura

```
MQTT ─► backend-api ──(cola en memoria)──► notifier ──► servicio push del navegador ──► navegador (sw.js)
           │  decide destinatarios          │  firma VAPID y cifra (aes128gcm)
           └─ telematica.push_suscripciones └─ clave VAPID en el volumen notifier-data
```

- **`notifier`** es el único servicio del lado de la API con salida a internet. Solo lo alcanza el backend
  (`red_notificaciones`, interna) y sale por su propia red (`red_salida_notificaciones`). No publica puertos ni
  ve la base de datos. El backend sigue sin salida a internet.
- Solo se envía a servicios push conocidos (Google, Mozilla, Apple, Microsoft); el backend y el notifier lo
  validan por separado, para que nadie pueda registrar una URL interna como "suscripción" (SSRF).
- El envío no frena la recepción MQTT: el consumidor solo encola la alerta.
- Si el navegador revoca la suscripción (HTTP 404/410), el backend la borra.

## API (requiere sesión; las escrituras exigen el `Origin` del sitio)

| Método | Ruta | Uso |
|---|---|---|
| GET | `/api/notificaciones` | Si aplican al rol, clave pública VAPID y navegadores suscritos |
| POST | `/api/notificaciones/suscripcion` | Alta del navegador actual (`PushSubscription.toJSON()`) |
| DELETE | `/api/notificaciones/suscripcion` | Baja del navegador actual (solo las propias) |
| POST | `/api/notificaciones/prueba` | Notificación de prueba a los navegadores propios |

Máximo 10 navegadores por cuenta. Todo queda en la bitácora de auditoría.

## Uso

En el dashboard: campana → **Avisos en este dispositivo** → activar. El navegador pide permiso; después se
puede **Enviar una prueba**.

- Chrome, Edge, Firefox y Android: funciona directo.
- iPhone/iPad (iOS 16.4+): primero *Compartir → Agregar a pantalla de inicio* y abrir el dashboard desde ahí.
- Requiere HTTPS (o `localhost`).

## Correo (alertas críticas)

Además del aviso del navegador, las **alertas críticas** (salida de emergencia abierta, extintor sin presión)
se envían por correo a una lista fija de destinatarios. Solo críticas: el correo es más lento y más invasivo.
Mismo contenido mínimo, mismo anti-spam (10 min por unidad + tipo). Apagado por defecto.

- Envía el `notifier` por SMTP con STARTTLS (puerto 587). La contraseña vive en
  `secrets/notifier/smtp_password`; nunca en el repo ni en `.env`.
- Los destinatarios (`CORREO_ALERTAS`) y la cuenta (`SMTP_*`) van en el `.env` **del servidor**: son datos
  reales y el repo es público.
- El técnico puede probarlo: campana → **Probar correo de alertas** (aparece solo si está configurado).
- Este SMTP es exclusivo del `notifier`; no configura los correos de inicio de sesión/invitación de Keycloak.
  Para estos últimos, consulta [Acceso por correo e invitaciones](despliegue-oracle.md#acceso-por-correo-e-invitaciones-keycloak).

### Activarlo en el servidor (Gmail)

Antes: en la cuenta de Gmail remitente (mejor una cuenta del proyecto que una personal), activar la
verificación en 2 pasos y crear una **contraseña de aplicación** en <https://myaccount.google.com/apppasswords>
(son 16 letras; Google la muestra una sola vez).

Los comandos van **por partes** y sin sangría: copiarlos tal cual en el servidor, uno por paso.

**Paso 1 — contraseña.** Pide la contraseña sin mostrarla (se puede pegar con espacios: se quitan) y no queda
en el historial. Debe terminar diciendo "Contraseña guardada".

```bash
cd ~/volvo-telematica
sudo install -d -m 0700 secrets/notifier
read -rs -p "Contraseña de aplicación de Gmail: " P; echo
printf '%s' "${P// /}" | sudo tee secrets/notifier/smtp_password >/dev/null; unset P
sudo make perms
sudo test -s secrets/notifier/smtp_password && echo "Contraseña guardada" || echo "Archivo vacío: repite el paso"
```

**Paso 2 — configuración.** Abrir `.env` con `nano .env` y agregar al final, con los datos reales (guardar
con Ctrl+O, Enter; salir con Ctrl+X):

```
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=cuenta-del-proyecto@gmail.com
SMTP_FROM=cuenta-del-proyecto@gmail.com
CORREO_ALERTAS=destinatario@ejemplo.com
```

`CORREO_ALERTAS` admite varias direcciones separadas por coma. Para revisar que no quedó nada repetido o a
medias: `grep -nE "SMTP_|CORREO_" .env`.

**Paso 3 — reiniciar y comprobar.** `--wait` espera a que los dos servicios estén listos (unos segundos); sin
eso, la comprobación puede correr antes de tiempo y dar "Connection refused". El segundo comando debe imprimir
`{'configurado': True}`; si dice `False`, falta la contraseña o algún `SMTP_*`.

```bash
sudo docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --wait notifier backend-api
sudo docker compose -f docker-compose.yml -f docker-compose.prod.yml exec backend-api python -c "import urllib.request,json;print(json.load(urllib.request.urlopen('http://notifier:8080/correo')))"
```

**Paso 4 — prueba.** Entrar como `tecnico` → campana → **Probar correo de alertas**. Si no llega en un par de
minutos, revisar spam y `sudo docker compose logs notifier` (dice "Correo enviado" o el tipo de error, sin
datos sensibles).

Gmail permite ~500 correos al día desde una cuenta personal: suficiente para la demo. Para producción, un
servicio transaccional (Brevo, Resend, Amazon SES) con dominio propio verificado (SPF/DKIM) llega mejor y no
cae en spam.

## Operación

- **No borrar el volumen `notifier-data`**: guarda la clave privada VAPID. Si cambia, todas las suscripciones
  dejan de funcionar y cada usuario tendría que volver a activarlas.
- `VAPID_SUB` (`.env`): contacto del emisor. Safari/Apple rechaza los envíos si no es un `mailto:` o `https:` real.
- Instalación existente: aplicar `database/init/08_notificaciones.sql` (ver `docs/ejecucion-local.md` §7).

## Siguientes pasos (no implementados)

1. Canal para críticas que nadie atiende: Telegram (demo) o WhatsApp Business (producción) al responsable.
2. Botón "Atendida" y escalamiento al técnico si una crítica no se atiende en X minutos.
3. Correo por usuario (tomado de su cuenta en Keycloak) en lugar de una lista fija, resumen diario y
   preferencias por usuario (qué recibe y en qué horario).
