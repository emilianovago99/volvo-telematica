# Conexión al FMS Gateway (CAN, solo escucha)

El Volvo 9800 y el 9800 DD tienen **FMS Gateway**: la salida CAN que Volvo Buses pone para telemática de
terceros (estándar ACEA Bus FMS v4, tramas SAE J1939). Es una copia filtrada de la red del autobús y no deja
pasar nada hacia adentro. La UNO Q se conecta **ahí, en solo escucha**. Nunca al OBD ni a la red CAN interna.

Explicación visual (qué es CAN, cómo se decodifica una trama, montaje): artefacto "Arduino en la red CAN".

## Qué se lee

| Dato (`vehiculo.*`) | PGN | Trama | Para qué |
|---|---|---|---|
| `velocidad_kmh` | 65265 CCVS | bytes 2–3 × 1/256 | El ultrasónico del WC solo se evalúa detenido (el agua se mueve en curvas) |
| `motor_rpm` | 61444 EEC1 | bytes 4–5 × 0.125 | ¿La falla aparece con el motor encendido? (vibración, ruido eléctrico) |
| `puertas_abiertas` | 65102 DC1 | byte 1, bits 1–4 (0/1 abierta, 2 cerradas) | Contexto de paradas; ciclos de puertas de pasajeros |
| `odometro_km` | 65217 VDHR | bytes 1–4 × 5 m | Desgaste por kilómetro (Posventa) |
| `motor_horas` | 65253 HOURS | bytes 1–4 × 0.05 h | Desgaste por hora de motor (Posventa) |
| `temp_exterior_c` | 65269 AMB | bytes 4–5 × 0.03125 − 273 | ¿La falla coincide con calor? |

Decodificador: `edge-device/volvo_edge/fms.py`. Los valores "no disponible" (≥ 0xFB…), viejos (> 10 s) o fuera
de rango no se envían. Fuera de rango tumbaría el mensaje entero, sensores incluidos. Pendiente de confirmar con
Volvo: qué PGN trae el paquete estándar del 9800 (Volvo menciona puertas, velocidad, odómetro y ~40 testigos;
no nombra horas de motor ni temperatura exterior).

## Cómo viaja

```
FMS Gateway ──CAN (solo escucha)──► UNO Q: decodifica ──► mensaje + bloque "vehiculo" ──HMAC──► MQTTS (mTLS)
```

El bloque `vehiculo` es **opcional** y va dentro del mismo mensaje de cada 5 s. La firma HMAC lo cubre: si
alguien altera la velocidad en el camino, el backend rechaza el mensaje con `firma_invalida`. El backend lo
guarda en las columnas `veh_*` de `telematica.telemetria` (`database/migrations/003_vehiculo_fms.sql`) y lo
reenvía por `/ws/live`. Si la BD no tiene la migración, guarda los sensores y descarta solo el bloque del FMS.

## Tres candados: el dispositivo no puede transmitir

Basta con uno; se ponen los tres porque son independientes.

1. **Físico:** el TXD del transceptor CAN no se conecta.
2. **Transceptor:** pin S en alto (modo silencio; p. ej. TJA1051T/3).
3. **Software:** la interfaz va en `listen-only` (no manda ni el ACK). `LectorCan` **se niega a arrancar** si
   `ip -details link show can0` no dice `LISTEN-ONLY`, y no tiene ningún método de envío.

## Montaje (Ruta B: adaptador USB-CAN en el lado Linux)

```bash
sudo ip link set can0 up type can bitrate 250000 listen-only on   # 250 kbit/s es lo habitual en J1939
candump can0                                                       # (can-utils) ver tramas en vivo
EDGE_FMS=can0 python -m volvo_edge.publisher                      # o EDGE_FMS=can0 en el unit systemd
```

Si no saben la velocidad de la red, prueben 250000 y luego 500000. En solo escucha no hay riesgo: con la
velocidad equivocada simplemente no se ve nada.

## Demo sin autobús

En la mesa: dos cables trenzados con **120 Ω en cada punta**, un adaptador USB-CAN en la laptop ("autobús") y
otro en la UNO Q (en listen-only).

```bash
# Laptop: hace de FMS Gateway con un recorrido de 120 s (parada, arranque, crucero, frenado)
sudo ip link set can0 up type can bitrate 250000
python tools/fms_simulador.py --canal can0

# Sin ningún hardware
python tools/fms_simulador.py --imprimir                 # muestra tramas y valores
EDGE_FMS=simulado python -m volvo_edge.publisher         # el publicador simula el FMS internamente

# Interfaz virtual de Linux (misma máquina, sin adaptadores)
sudo modprobe vcan && sudo ip link add vcan0 type vcan && sudo ip link set vcan0 up
python tools/fms_simulador.py --canal vcan0 &  EDGE_FMS=vcan0 python -m volvo_edge.publisher
```

Para el jurado: con la UNO Q en listen-only, intenten `cansend can0 18FEF100#0000000000000000` desde ella y
muestren que la otra punta no recibe nada.
