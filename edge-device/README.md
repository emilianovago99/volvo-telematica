# edge-device — Arduino UNO Q (Debian)

Publicador de telemetría de carrocería. **No se conecta al bus CAN ni al OBD del autobús**: todos los
sensores son propios, alimentados de forma independiente y montados sin modificar sistemas del vehículo.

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

## Pendiente (equipo Edge)

- `McuBridgeSensors`: lectura real desde el MCU STM32.
- Buffer local cifrado (store-and-forward) para zonas sin cobertura.
- Sincronización de hora (NTP/GNSS): sin reloj correcto el backend rechaza por `fuera_de_ventana`.
- Ajustar `DeviceAllow` del unit systemd al dispositivo real del puente MCU.
