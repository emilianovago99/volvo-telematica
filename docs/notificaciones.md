# Notificaciones push

Avisos del sistema operativo (como los de WhatsApp Web) cuando una unidad necesita atención, aunque el
dashboard esté cerrado. Estándar Web Push con claves VAPID: sin proveedor pagado y con el contenido cifrado de
extremo a extremo (el servicio push del navegador no puede leerlo).

## Quién recibe qué

Cada rol recibe lo que **puede atender**, no "lo más grave". Por eso la política va por **rol y categoría**
(`backend-api/app/notifications/policy.py`, `POLITICA`), no por severidad.

| Categoría | Ejemplos | Responsable (opera la flota) | Técnico (Volvo, producto) |
|---|---|---|---|
| Seguridad del pasajero | Extintor sin presión, salida de emergencia abierta | Aviso **inmediato** que se queda en pantalla + **correo** | — |
| Operación | A/C, CO₂, agua, sanitario, temperatura de cabina | Aviso **agrupado** | — (dashboard y reporte diario de confiabilidad) |
| Sin señal | Unidad sin enviar datos | Aviso agrupado a los **15 min** | — (reporte diario: unidades sin señal por más de 1 h) |
| Mantenimiento | Sensor al 80 % / 90 % de su vida útil | **Correo de posventa** en ambos umbrales; aviso **silencioso** solo al 90 % | — (pestaña Vida útil y reporte diario) |
| Ciberseguridad | Firma inválida, replay, unidad desconocida | — | Aviso **inmediato** con el primero; luego **un resumen cada 15 min**. **Correo**: el primero y luego un resumen por hora |
| Info | Humedad | Solo dashboard | Solo dashboard |

- **El chofer no recibe nada en el celular**: va manejando.
- **El técnico solo recibe seguridad** (ataques). Las alertas de sensores de cada unidad no le interesan una por
  una: las lee juntas, una vez al día, en el **reporte diario de confiabilidad**.
- El alcance es el mismo que el del WebSocket (`backend-api/config/assignments.json`): un responsable solo recibe
  avisos de las unidades de su empresa.
- **En el dashboard** las ventanas emergentes siguen el mismo criterio: el responsable ve emergencias, operación
  y sin señal; el técnico, los ataques bloqueados. Todo lo demás queda en la campana y en la bitácora.

## Anti-spam

- El motor de alertas emite una sola vez mientras la condición sigue activa; además, la misma alerta (unidad +
  **familia**: "alta" y "baja" del mismo sensor cuentan como una) no se repite, ni por aviso ni por correo, antes
  de **1 hora** (`NOTIF_ENFRIAMIENTO_S`, 3600). Así un valor que oscila cerca del umbral, o sensores que se mueven
  en una demostración, no generan una ráfaga. La bitácora y el dashboard sí muestran cada alerta.
- **Agrupación** (`VENTANA_S`, 3 min por usuario): el primer aviso sale al instante; lo que llegue en los
  siguientes 3 minutos se junta en uno solo ("2 unidades requieren atención" + las primeras tres). Una racha
  produce como máximo un aviso cada 3 minutos. Las emergencias no esperan.
- **Ataques** (`ATAQUES_S`, 15 min): el primero sale al instante; después, un solo resumen por ventana
  ("12 mensajes rechazados en los últimos 15 min"). El aviso nunca incluye datos del mensaje rechazado (los
  controla el atacante).
- **Sin señal** (`notifications/senal.py`): un aviso por umbral y por corte; se re-arma cuando la unidad vuelve a
  reportar. Al reiniciar el backend se siembra con la última recepción de cada unidad, así un corte viejo no se
  vuelve a avisar. El aviso de 15 min se **guarda como alerta** (`sin_senal`): queda en la bitácora y sirve para
  analizar la conectividad por modelo.
- Contenido mínimo en el aviso: `Emergencia · VOLVO-9800-02` + texto fijo por tipo. Sin valores de sensores ni
  nombres: la notificación se ve en la pantalla de bloqueo. La misma alerta reemplaza a la anterior (`tag`).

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
| GET | `/api/notificaciones/resumen?tipo=diario\|confiabilidad` | Vista previa del reporte por correo (texto, HTML y CSV) |
| POST | `/api/notificaciones/resumen` | Envía ese reporte ahora a sus destinatarios |

Máximo 10 navegadores por cuenta. Todo queda en la bitácora de auditoría.

## Uso

En el dashboard: campana → **Avisos en este dispositivo** → activar. El navegador pide permiso; después se
puede **Enviar una prueba**.

- Chrome, Edge, Firefox y Android: funciona directo.
- iPhone/iPad (iOS 16.4+): primero *Compartir → Agregar a pantalla de inicio* y abrir el dashboard desde ahí.
- Requiere HTTPS (o `localhost`).

## Correo: emergencias, posventa y reportes

Apagado por defecto. Lo envía el `notifier` por SMTP con STARTTLS (puerto 587); la contraseña vive en
`secrets/notifier/smtp_password`, nunca en el repo ni en `.env`. Las direcciones son datos reales y van solo en
el `.env` **del servidor**.

| Correo | Cuándo | A quién |
|---|---|---|
| **Emergencia** | Extintor sin presión o salida de emergencia abierta | Empresa de la unidad |
| **Posventa** | Un sensor llega al 80 % (programar en el próximo servicio) o al 90 % (cambio prioritario) | Empresa de la unidad |
| **Resumen diario** | Cada día a las `RESUMEN_DIARIO_HORA` (7:00) | Empresa (responsable) |
| **Reporte de confiabilidad** | Cada día a las `RESUMEN_TECNICO_HORA` (8:00) | Técnicos de Volvo |
| **Ataque bloqueado** | El primero al instante; luego un resumen por hora mientras siga | Técnicos de Volvo |

- **Posventa**: dice qué sensor, de qué unidad, a qué % llegó y cuándo llega al 100 %; recomienda qué hacer,
  qué refacción pedir (modelo del sensor) y a quién llamar (`CONTACTO_POSVENTA`). Pide registrar el cambio en el
  dashboard para reiniciar el contador.
- **Resumen diario** (responsable): unidades reportando y sin señal, alertas de 24 h por categoría, unidades
  con más alertas, lo que más se repitió, y mantenimiento (cambiar ya / próximos con fecha) con recomendación y
  contacto. Adjunto: CSV de las alertas del día.
- **Reporte de confiabilidad** (técnico, diario; ya no hay reporte semanal): hallazgos (incluye si un problema
  aparece en **todos** los clientes con ese modelo, apunta a producto, o en **uno solo**, apunta a uso),
  confiabilidad por modelo de las últimas 24 h normalizada por unidad con tendencia contra el día anterior, vida
  útil por tipo de sensor (cambios a 30 y 90 días), conectividad y ciberseguridad. Adjuntos: reporte por modelo,
  plan de reemplazos y alertas de 24 h (CSV).
- **Formato**: cada correo va en **HTML con la marca** (logo incrustado, paleta del dashboard, color por
  urgencia, botón) y en texto plano para clientes que no muestran HTML
  (`backend-api/app/notifications/correo_html.py`; el logo está en `notifier/notifier/logo.png`).
- **Enlaces directos**: los correos y las notificaciones abren la unidad y la pestaña exactas
  (`/#tab=unidades&bus=VOLVO-9800-01`, `/#tab=mantenimiento&bus=…`, `/#tab=seguridad`). Si no hay sesión, se
  inicia sesión y luego se llega a ese mismo lugar.
- **Vista previa**: campana → *Reportes por correo* → *Ver resumen diario* / *Ver reporte de confiabilidad*.
  Muestra el correo tal como llega (o solo el texto) y permite descargar los CSV aunque el correo no esté
  configurado; si lo está, **Enviar ahora**. API: `GET/POST /api/notificaciones/resumen?tipo=diario|confiabilidad`
  (diario: responsable de su empresa o técnico; confiabilidad: técnico).
- Destinatarios: lo de cada empresa (emergencias, posventa, resumen diario) va **solo** a su lista en
  `CORREO_EMPRESAS`; sin lista, no se envía (nunca cae a la lista general, que es de Volvo). Lo del técnico va a
  `CORREO_TECNICOS` y, si falta, a `CORREO_ALERTAS`.
- El técnico puede probar el correo: campana → **Probar correo de alertas** (si está configurado).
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
# Opcional:
CORREO_EMPRESAS={"omnibus":["jefe@omnibus.com"],"tec-laguna":["flota@tec.mx"]}
CORREO_TECNICOS=ingenieria@ejemplo.com
CONTACTO_POSVENTA=Centro de servicio · posventa@ejemplo.com · 800 000 0000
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

1. Canal para emergencias que nadie atiende: Telegram (demo) o WhatsApp Business (producción) al responsable.
2. Botón "Atendida" y escalamiento si una emergencia no se atiende en X minutos.
3. Correo por usuario (tomado de su cuenta en Keycloak) en lugar de listas por empresa, y preferencias por
   usuario (qué recibe y en qué horario).
