# Plan de validación

Cada caso debe documentarse con comando + evidencia (captura o log) en `docs/evidencias/` antes de la entrega.

## A. No interferencia con CAN (criterio Alta)

| ID | Prueba | Resultado esperado |
|---|---|---|
| A1 | Inspección física y fotográfica del montaje | Ningún cable al conector OBD-II ni a líneas CAN-H/CAN-L |
| A2 | Lista de materiales | Solo sensores propios; ningún lector comercial ni transceptor CAN |
| A3 | Alimentación | Fuente independiente (o toma auxiliar con aislamiento), no cableado de ECU |
| A4 | `ip link` en el UNO Q | No existen interfaces `can*` |

## B. Ciberseguridad

| ID | Prueba | Comando / método | Resultado esperado |
|---|---|---|---|
| B1 | Superficie expuesta | `nmap -p- <host>` | Solo 443 y 8883 abiertos |
| B2 | BD inaccesible | `psql -h <host> -p 5432` desde fuera | Conexión rechazada |
| B3 | MQTT anónimo | `mosquitto_pub -h <host> -p 8883 --cafile ca.crt -t x -m y` (sin cert cliente) | Handshake TLS rechazado |
| B4 | MQTT en claro | `mosquitto_pub -h <host> -p 1883 ...` | Puerto cerrado |
| B5 | Suplantación de tópico | Cert de `VOLVO-9800-01` publicando en `volvo/buses/OTRO/telemetry` | Descartado por ACL (log del broker) |
| B6 | Firma inválida | Publicar payload con `signature` alterada | `eventos_seguridad.tipo = firma_invalida`, visible en dashboard |
| B7 | Replay | Reenviar un mensaje capturado | `replay_seq` |
| B8 | Mensaje viejo | `timestamp` −60 s, re-firmado | `fuera_de_ventana` |
| B9 | Campo extra (minimización) | Agregar `"gps": [...]` | `esquema_invalido` |
| B10 | Menor privilegio BD | Como `telemetry_writer`: `SELECT`/`DELETE` | `permission denied` |
| B11 | Menor privilegio BD | Como `dashboard_reader`: `INSERT` | `read-only transaction` / `permission denied` |
| B12 | TLS | `testssl.sh <host>:443` y `:8883` | Sin protocolos < TLS 1.2, sin cifrados débiles |
| B13 | Contenedores | `docker inspect` | `User` ≠ root, `CapDrop=ALL`, `ReadonlyRootfs=true` |
| B14 | SELinux | `getenforce`; `ls -Z secrets/` | `Enforcing`; etiquetas `container_file_t` con MCS distintos |
| B15 | Secretos en Git | gitleaks en CI | 0 hallazgos |

Los casos B6–B9 ya tienen tests unitarios (`backend-api/tests/test_pipeline.py`); en la demo se repiten de punta a
punta con `mosquitto_pub`.

## C. Funcional

| ID | Prueba | Resultado esperado |
|---|---|---|
| C1 | Latencia sensor → dashboard | < 2 s con intervalo de 5 s |
| C2 | Corte de red del bus 2 min | Reconexión automática; `seq` continúa (no se reinicia) |
| C3 | Reinicio del UNO Q | `seq` persistido; mensajes aceptados |
| C4 | Reinicio del backend | Replays anteriores siguen rechazados (siembra desde BD) |
| C5 | Umbral de A/C superado | Alerta en dashboard y en `telematica.alertas` |
| C6 | Tendencias | Gráfica de últimas 24 h por variable |
