# Ejecución local (Fedora / Rocky Linux)

Levanta los servicios en tu máquina y simula un autobús sin hardware.

> Estado actual: los datos fluyen **bus → broker → backend → PostgreSQL → dashboard en vivo**. Las lecturas,
> las alertas de carrocería y los mensajes rechazados (bitácora de ciberseguridad) se guardan en la BD; el
> anti-replay se siembra desde la BD al arrancar, así que un reinicio del backend no reabre la puerta a replays.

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

Si ya habías generado secretos antes de añadir la demo de identidad, no es necesario regenerar toda la PKI:

```bash
mkdir -p secrets/keycloak
test -f secrets/keycloak/demo_password || (umask 077; openssl rand -hex 24 > secrets/keycloak/demo_password)
sudo make perms
```

No sobrescribas esa contraseña si ya existe y quieres conservarla. Para una instalación nueva, `make secrets`
genera el archivo automáticamente.

`sudo make perms` deja `secrets/<servicio>/` legible solo por el contenedor. Para **regenerar** secretos:
`sudo rm -rf secrets/{pki,mqtt-broker,database,backend-api,frontend-dashboard,devices}` y repetir el paso 1.
Si cambias contraseñas de BD también borra el volumen: `docker compose down -v`.

## 2. Levantar los servicios

```bash
make up         # docker compose up -d --build   (la primera vez tarda: compila el frontend)
make ps         # comprobar los servicios; Keycloak puede tardar en iniciar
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

La demo solo funciona en **https://localhost**, y el puerto web está limitado a la interfaz local.
Inicia sesión con `tecnico`, `responsable`, `chofer` o `chofer-otro`. Todas son cuentas de prueba que
comparten una contraseña aleatoria local; para consultarla ejecuta `sudo cat secrets/keycloak/demo_password`
sin compartirla ni incluirla en capturas. `chofer-otro` está asignado a `VOLVO-9800-02` y no debe recibir
los mensajes del simulador `VOLVO-9800-01`.

Qué ve cada rol:

| Usuario | Rol | Alcance |
|---|---|---|
| `tecnico` | Técnico (Volvo) | Todas las empresas (Tec Laguna, Omnibus) y la bitácora general de todas las unidades |
| `responsable` | Responsable (Tec Laguna) | Las unidades de su empresa: `VOLVO-9800-01` y `VOLVO-9800-02` |
| `chofer` | Chofer | Solo la unidad que opera: `VOLVO-9800-01` |
| `chofer-otro` | Chofer | Solo la unidad que opera: `VOLVO-9800-02` |

Los grupos y usuarios de demostración están en `identity/realm-demo.json`. Las empresas, sus unidades y el
alcance por identificador de usuario están en `backend-api/config/assignments.json`: un responsable necesita
`empresa`, un chofer `empresa` y `bus` (de esa empresa), y un técnico solo tiene que figurar en `usuarios`.
El campo opcional `nombre` de cada usuario es una etiqueta legible que aparece en **Permisos → Por cuenta**;
si se omite, se muestra el nombre de usuario de la sesión cuando está disponible y, en su defecto, el ID de Keycloak.
Una unidad pertenece a una sola empresa. Para revisar la interfaz sin backend: `npm run dev` y abrir
`/?demo`, `/?demo=responsable` o `/?demo=chofer`. Reinicia el backend tras cambiar asignaciones: las sesiones
locales se perderán. Tras editar el archivo del realm, recrea Keycloak con
`docker compose up -d --force-recreate keycloak`; esto borra el estado del Keycloak de demo y vuelve a importar
los usuarios. Los cambios en grupos se reflejan en nuevas sesiones.

La pantalla de inicio de sesión de Keycloak usa el tema `identity/themes/telematica` (misma identidad visual que
el dashboard, en español). Keycloak corre en modo desarrollo sin caché de temas, así que los cambios de CSS o de
textos se ven al recargar la página. El panel de la izquierda usa `resources/img/autobus.png`, un render estático
del gemelo digital 3D (librea `generica`, sin colores de estado, con pasajeros agregados solo para ese render) para
no cargar three.js en el login; si cambia el modelo, vuelve a renderizarlo con fondo transparente y recórtalo. La
sensación de movimiento (ciudad, carril y suspensión) es solo CSS, tiene botón de pausa y se desactiva con
"reducir movimiento". Al pulsar "Entrar", el autobús arranca y sale del panel y el formulario se envía al terminar
la animación (≈ 1 s, `resources/js/hero.js`); con la animación pausada o "reducir movimiento" se envía de
inmediato. Si Keycloak responde con un error, la escena aparece detenida hasta que el usuario vuelve a escribir; solo cambiar `loginTheme` u otros ajustes del realm requiere recrearlo. Si un
inicio de sesión es rechazado, el backend regresa a `/?error=<código>` (`cancelado`, `sesion_vencida`, `sin_rol`,
`sin_unidad`, `no_autorizado`) y el dashboard muestra el mensaje correspondiente.

**Paneles personalizables.** Debajo del detalle de la unidad y en el resumen de flota, **Personalizar** permite
arrastrar los paneles para reordenarlos, cambiar su ancho (1/3, 1/2, 2/3, completo), ocultarlos o volver a
agregarlos y restablecer el diseño. Cada panel guarda su configuración (sensor y periodo del histórico, filtros
de alertas…). En la unidad, *Diseño propio para …* hace que esa unidad tenga un diseño distinto del común.
Se guarda por usuario en el navegador. Los indicadores y la gráfica *Alertas por tipo* filtran la bitácora al
hacer clic; el ranking y la matriz de sensores abren la unidad.

**Empresas.** El técnico cambia, **para todos los usuarios**, el nombre visible, la abreviatura y el color de
identificación de una empresa (✎ en la tarjeta o junto al nombre de la empresa abierta). El cambio llega en vivo a
quien la esté viendo y queda en `telematica.empresas_perfil_historial` (quién, cuándo, antes y después). El nombre
oficial sigue siendo el de `backend-api/config/assignments.json`. Con ☆ cada usuario fija empresas al inicio (eso
sí es personal). El color aparece en la bitácora, el ranking, la matriz, las notificaciones y en *Alertas en el
tiempo → Agrupar por empresa*.

**Estilos del autobús** (botón *Estilo* en el gemelo 3D). Una **biblioteca** de estilos con nombre (colores, franjas,
escudo y arte/logo del costado) con vista previa 3D en vivo:
- **Aplicar** un estilo a una unidad o a toda la empresa (la unidad tiene prioridad; sin estilo se hereda:
  unidad → empresa → predeterminado). Al **editar** un estilo cambian todas las unidades que lo usan.
- **Crear**, **renombrar**, **duplicar** y **eliminar** (lógico: quienes lo usaban vuelven a heredar). Los
  predeterminados (Gatos Negros, Omnibus, Genérico) solo se duplican.
- **Versiones anteriores** de cada estilo, con *Restaurar*.
- Técnico: estilos para todas las empresas (o para una) y edita cualquiera. Responsable: los de su empresa (usa
  los generales sin editarlos). Chofer: solo ve.
- Tablas `telematica.estilos_biblioteca` (+ historial) y `telematica.estilos.estilo_id`; las personalizaciones
  anteriores se migran solas a estilos "Estilo de …". En una BD local existente: `make migrar`.

**Permisos** (clic en tu nombre, arriba a la derecha → *Permisos*). En **Por rol**, el técnico decide,
por empresa, qué paneles ve el responsable y el chofer y si pueden exportar CSV; el responsable decide qué ve el chofer
de su empresa. En **Por cuenta**, se pueden restringir permisos de una cuenta asignada sin superar lo que permite su rol,
o restablecerla para que herede de nuevo los permisos del rol. El técnico administra responsables y choferes; el
responsable, solo choferes de su empresa. Los cambios se reflejan al actualizarse la sesión (≤ 15 s) y quedan
registrados en `telematica.permisos_vista_historial` o `telematica.permisos_cuenta_historial`. El gemelo 3D y las
lecturas de sensores siempre son visibles. Valores por defecto y catálogo:
`backend-api/app/security/permisos.py`. El backend bloquea el histórico (`/api/buses/{id}/resumen`) a quien no tenga
Histórico, Estadísticas ni Conectividad.

Deberías ver **En línea** en la barra superior y la tarjeta del vehículo actualizándose para una unidad autorizada.
La sesión se renueva con el uso: mientras el dashboard esté abierto no se cierra; vence tras 7 días sin usarse
(`APP_SESSION_INACTIVIDAD_S`) y, en todo caso, a los 30 días de haber entrado (`APP_SESSION_MAX_S`). Las sesiones
viven en la memoria del backend: reiniciarlo o redesplegarlo pide entrar de nuevo. Cerrar sesión elimina la sesión de la aplicación; no cierra la
sesión SSO de Keycloak, pero el siguiente acceso vuelve a pedir credenciales.

**Solo demo:** no hay MFA, federación empresarial, revocación inmediata ni persistencia compartida de sesiones.
No expongas Keycloak o el dashboard a internet y no uses estas cuentas como certificación de empleados.
Keycloak recibe la contraseña de demo mediante una variable interna del proceso para importar las cuentas;
esto no es un mecanismo apropiado para producción.

## 5. Probar los controles de seguridad

### Con el script de ataques de ejemplo (recomendado para la demo)

Con el simulador corriendo, en otra terminal:

```bash
cd ~/Documents/volvo/edge-device && . .venv/bin/activate
export EDGE_CRED_DIR=../secrets/devices/VOLVO-9800-01 EDGE_STATE_DIR=./state EDGE_BROKER_HOST=localhost
python tools/ataques_demo.py --lista                      # qué hace cada ataque
python tools/ataques_demo.py                              # todos, uno tras otro
python tools/ataques_demo.py --solo replay_seq topico_no_coincide
python tools/ataques_demo.py --rafaga 40                  # 40 firmas falsas (llena la bitácora)
```

| Ataque | Qué simula | Código en la bitácora |
|---|---|---|
| `firma_invalida` | Mensaje alterado por alguien sin la clave HMAC del bus | `firma_invalida` |
| `replay_seq` | Reenvío de un mensaje legítimo con una secuencia ya usada | `replay_seq` |
| `fuera_de_ventana` | Mensaje capturado y reenviado 10 min después | `fuera_de_ventana` |
| `esquema_invalido` | Lectura imposible (A/C a 500 °C) | `esquema_invalido` |
| `inyeccion_campo` | Campo extra `"comando"` que intenta dar órdenes al bus | `esquema_invalido` |
| `payload_malformado` | Basura / intento de inyección SQL en lugar de JSON | `payload_malformado` |
| `topico_no_coincide` | El bus 01 dice ser el bus 02 (suplantación) | `topico_no_coincide` |
| `acl_otro_bus` | Publicar en el tópico de otro bus | lo descarta el broker (no llega al backend) |
| `sin_certificado` | Conexión sin certificado de cliente | rechazo en el handshake TLS |

Los rechazos aparecen al instante en *técnico → Empresas → Ciberseguridad*. Ningún mensaje del script se acepta,
así que no altera la secuencia del simulador. `tools/` no forma parte del paquete que se instala en el autobús.

### Manualmente con `mosquitto_pub`

```bash
cd ~/Documents/volvo
D=secrets/devices/VOLVO-9800-01
SIG=$(printf '0%.0s' {1..64})

# a) Firma falsa -> evento "firma_invalida" en los logs del backend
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

## 7. Actualizar una instalación existente

Los scripts de `database/init/` solo se ejecutan cuando el volumen de la BD está vacío. Si ya tenías la
demo levantada, aplica las migraciones y reconstruye:

```bash
cd ~/Documents/volvo
git pull
make migrar                                      # aplica el SQL nuevo (idempotente: se puede repetir)
docker compose up -d --build notifier backend-api frontend-dashboard
```

Síntomas de una BD sin actualizar: el dashboard muestra **"Sin conexión con el servidor"** porque `/api/auth/me`
responde 503 "Auditoría no disponible" (falta `telematica.auditoria`), o el backend registra
`No se pudo persistir la lectura … (UndefinedColumnError)` (faltan columnas de sensores).

Alternativa (borra todos los datos): `docker compose down -v && make up`.

Comprobar la persistencia y el anti-replay tras reinicio:

```bash
docker compose restart backend-api
docker compose logs backend-api | grep "Anti-replay sembrado"     # "... para 1 unidades"
docker compose exec -T database psql -U volvo_admin -d volvo_telemetry \
  -c "SELECT bus_id, count(*), max(seq) FROM telematica.telemetria GROUP BY bus_id;"
```

Alertas: con el simulador corriendo se disparan al **entrar** en la condición (no en cada lectura) y se
re-arman cuando el valor vuelve a la normalidad. Reglas y umbrales en `backend-api/app/alerts/rules.py`.

API (requiere sesión; mismo alcance por rol que `/ws/live`):

| Endpoint | Uso |
|---|---|
| `GET /api/buses` | Unidades visibles con modelo y última recepción |
| `GET /api/buses/{bus_id}/telemetry?desde=&hasta=&limite=` | Tendencias (por defecto 30 min, máx. 24 h) |
| `GET /api/alerts?bus_id=&horas=` | Alertas recientes (por defecto 24 h) |
| `GET /api/security-events?horas=` | Bitácora de ciberseguridad y conteos (solo técnico) |

## 8. Apagar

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
