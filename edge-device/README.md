# edge-device — Arduino UNO Q (Debian)

Publicador de telemetría de carrocería. **Nunca se conecta al OBD ni a la red CAN interna del autobús**: los
sensores son propios, alimentados de forma independiente y montados sin modificar sistemas del vehículo.
Opcionalmente lee el **FMS Gateway** de Volvo (la salida CAN para telemática de terceros) en **solo escucha**;
ver [`docs/conexion-can.md`](../docs/conexion-can.md) y la variable `EDGE_FMS` abajo.

| Variable | Sensor sugerido | Montaje no intrusivo |
|---|---|---|
| `ac_temp_c` | DS18B20 | Sonda adherida a la rejilla del difusor de A/C |
| `wc_nivel_pct` | Ultrasónico (JSN-SR04T) | Sobre la tapa del tanque, sin perforar |
| `wc_puerta_abierta` | Reed switch + imán | Adhesivo en marco y puerta del WC |
| `luz_interior_lux` | BH1750 (I²C) | Junto al plafón |

## Credenciales en el dispositivo

Copiar `secrets/devices/<BUS_ID>/` del servidor a `/etc/volvo-edge/` (dueño `root:volvo-edge`, modo `0440`,
directorio `0750`): `ca.crt`, `client.crt`, `client.key`, `hmac.key`. El CN de `client.crt` **debe** ser el `BUS_ID`.

## Desarrollo local (sin hardware)

```bash
python -m venv .venv && . .venv/bin/activate && pip install -r requirements.txt
EDGE_CRED_DIR=../secrets/devices/VOLVO-9800-01 EDGE_STATE_DIR=./state \
EDGE_BROKER_HOST=localhost python -m volvo_edge.publisher
```

### Sensores instalados (`EDGE_SENSORES`)

Cada unidad envía **solo** los sensores que tiene instalados. Se configuran con una lista separada por comas
de claves del catálogo (`volvo_edge/sensors.py` → `CATALOGO`, ver `docs/sensores-configurables.md`):

```bash
EDGE_SENSORES=ac_temp_c,wc_nivel_pct,wc_puerta_abierta   # prototipo (valor por defecto si se omite)
EDGE_SENSORES=ac_temp_c,luz_interior_lux,cabina_co2_ppm   # p. ej. urbano sin sanitario
```

Una clave fuera del catálogo hace que el servicio **no arranque** (mejor fallar al inicio que publicar
mensajes que el backend rechazará como `esquema_invalido`).

### Simulador (`EDGE_SIM_FALLAS`)

Sin hardware, el publicador usa un simulador con uso realista (puerta, agua que baja y se recarga, A/C) y mete
fallas típicas de los sensores (DS18B20 en 85 °C, saltos, sensor que deja de reportar, ecos del HC-SR04) para la
vista Ingeniería. `EDGE_SIM_FALLAS=0` las apaga.

### Datos del FMS Gateway (`EDGE_FMS`)

```bash
EDGE_FMS=simulado   # recorrido simulado (parada, arranque, crucero, frenado), sin hardware
EDGE_FMS=can0       # adaptador USB-CAN conectado al FMS Gateway; la interfaz DEBE estar en listen-only:
sudo ip link set can0 up type can bitrate 250000 listen-only on
```

Si `can0` no está en listen-only el servicio **no arranca** la lectura (una interfaz normal confirma cada trama
con ACK, es decir, escribe en el bus). `tools/fms_simulador.py` hace de autobús en la demo (ver la guía).

## Pendiente (equipo Edge)

- `McuBridgeSensors`: lectura real desde el MCU STM32.
- Buffer local cifrado (store-and-forward) para zonas sin cobertura.
- Sincronización de hora (NTP/GNSS): sin reloj correcto el backend rechaza por `fuera_de_ventana`.
- Ajustar `DeviceAllow` del unit systemd al dispositivo real del puente MCU.
