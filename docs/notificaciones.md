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

### Activarlo en el servidor (Gmail)

1. En la cuenta de Gmail remitente: activar la verificación en 2 pasos y crear una **contraseña de aplicación**
   (Cuenta de Google → Seguridad → Contraseñas de aplicaciones). Son 16 letras.
2. En el servidor:

   ```bash
   cd ~/volvo-telematica
   sudo install -d -m 0700 secrets/notifier
   # Pega la contraseña de aplicación (sin espacios) y Ctrl+D. No queda en el historial de la terminal.
   sudo sh -c 'cat > secrets/notifier/smtp_password'
   sudo make perms
   cat >> .env <<'FIN'
   SMTP_HOST=smtp.gmail.com
   SMTP_PORT=587
   SMTP_USER=tu-cuenta@gmail.com
   SMTP_FROM=tu-cuenta@gmail.com
   CORREO_ALERTAS=destinatario1@ejemplo.com,destinatario2@ejemplo.com
   FIN
   sudo docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d notifier backend-api
   ```

3. Entrar como `tecnico` → campana → **Probar correo de alertas**. Si no llega en un par de minutos, revisar
   spam y `sudo docker compose logs notifier` (dice "Correo enviado" o el tipo de error, sin datos sensibles).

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
