# Contratos de datos compartidos (v1)

Fuente única de verdad entre **edge-device** (Arduino UNO Q), **backend-api** y **frontend-dashboard**.
Cualquier cambio aquí requiere PR revisado por los responsables de las tres áreas (ver `CODEOWNERS`).

| Archivo | Qué define | Implementaciones que deben mantenerse sincronizadas |
|---|---|---|
| `telemetry.schema.json` | Payload MQTT de telemetría | `backend-api/app/contracts.py`, `edge-device/volvo_edge/signing.py`, `frontend-dashboard/src/types/telemetry.ts` |
| `test-vectors/telemetry_valid.json` | Vector de prueba de firma HMAC | Tests de `backend-api` y `edge-device` (ambos lo verifican en CI) |
| Este README §WebSocket | Eventos de `/ws/live` | `backend-api/app/ws/`, `frontend-dashboard/src/hooks/useLiveTelemetry.ts` |

## 1. Tópico MQTT

```
volvo/buses/{bus_id}/telemetry        QoS 1, retain = false
```

El broker solo permite a un dispositivo publicar en el tópico cuyo `{bus_id}` es igual al **CN de su certificado
cliente** (ACL `pattern write volvo/buses/%u/telemetry`).

## 2. Payload

```json
{
  "bus_id": "VOLVO-9800-01",
  "seq": 1,
  "timestamp": "2026-11-23T23:30:00Z",
  "nonce": "a1b2c3d4",
  "signature": "<HMAC_SHA256_HEX>",
  "sensores": {
    "ac_temp_c": 21.5,
    "wc_nivel_pct": 80.0,
    "wc_puerta_abierta": false,
    "luz_interior_lux": 420
  }
}
```

**Sensores (v1.1):** `sensores` es un **catálogo cerrado de 10 sensores opcionales**; cada unidad envía solo los
que tiene instalados (mínimo uno) y un sensor ausente se **omite** (`null` no es válido). El prototipo envía
`ac_temp_c`, `wc_nivel_pct` y `wc_puerta_abierta`. Catálogo completo y procedimientos:
[`docs/sensores-configurables.md`](../../docs/sensores-configurables.md). Vectores de prueba:
`test-vectors/telemetry_valid.json` (4 sensores) y `test-vectors/telemetry_valid_prototipo.json` (3 sensores).

**Datos del autobús (v1.2, opcional):** el bloque `vehiculo` lleva lo que la unidad lee del **FMS Gateway** de
Volvo en modo solo escucha: `velocidad_kmh`, `motor_rpm`, `puertas_abiertas`, `odometro_km`, `motor_horas` y
`temp_exterior_c`. Sin FMS se omite el bloque completo; un dato no disponible o viejo (> 10 s) se omite. Igual que
en `sensores`, `null`, claves fuera de la lista y bloques vacíos se rechazan. La firma HMAC cubre el bloque.
Vector de prueba: `test-vectors/telemetry_valid_fms.json`. Detalle: [`docs/conexion-can.md`](../../docs/conexion-can.md).

**Minimización de datos:** no se admiten campos adicionales (`additionalProperties: false`). No hay ubicación GPS,
identificadores de conductor/pasajeros, VIN ni tramas CAN crudas: del FMS solo viajan los 6 datos ya decodificados.

## 3. Firma HMAC-SHA256 (forma canónica)

```
canonical = JSON(payload sin el campo "signature"),
            con claves ordenadas alfabéticamente (recursivo),
            separadores "," y ":" sin espacios,
            codificado en UTF-8
signature = lower_hex( HMAC_SHA256( clave_del_bus, canonical ) )
```

Referencia en Python (idéntica en edge y backend):

```python
json.dumps(obj_sin_signature, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
```

- La clave HMAC es **única por autobús** (32 bytes aleatorios, hex) y nunca viaja por la red.
- El backend recalcula la forma canónica a partir del JSON **recibido** (no del modelo validado), de modo que la
  representación numérica (`80.0` vs `80`) se conserva tal como la firmó el dispositivo.
- La comparación es en tiempo constante (`hmac.compare_digest`).

## 4. Orden de validación en el backend

| # | Validación | Código de rechazo (`eventos_seguridad.tipo`) |
|---|---|---|
| 1 | Tamaño ≤ 4 KB y JSON válido | `payload_malformado` |
| 2 | Esquema (tipos, rangos, sin campos extra) | `esquema_invalido` |
| 3 | `bus_id` del payload == `{bus_id}` del tópico | `topico_no_coincide` |
| 4 | Bus registrado y con clave HMAC | `bus_desconocido` |
| 5 | Firma HMAC válida | `firma_invalida` |
| 6 | `abs(now - timestamp) <= 30 s` | `fuera_de_ventana` |
| 7 | `seq > último_seq_aceptado(bus)` | `replay_seq` |
| 8 | `nonce` no visto dentro de la ventana | `replay_nonce` |

La firma se verifica **antes** de mirar `seq`/`timestamp`: un atacante sin clave no puede "quemar" números de secuencia.
El estado de `seq` solo avanza tras verificar firma y ventana. `UNIQUE(bus_id, seq)` en la BD es la última defensa.

## 5. Eventos WebSocket `/ws/live` (servidor → navegador)

Mensajes JSON con sobre común `{ "type": ..., "data": ... }`:

```jsonc
{ "type": "telemetry",      "data": { "bus_id": "...", "seq": 1, "timestamp": "...", "received_at": "...", "sensores": { ... } } }
{ "type": "alert",          "data": { "bus_id": "...", "seq": 1, "tipo": "ac_temp_alta", "severidad": "advertencia", "mensaje": "...", "valor": 31.2, "creada_en": "..." } }
{ "type": "security_event", "data": { "tipo": "firma_invalida", "severidad": "critica", "bus_id": "...", "ocurrido_en": "...", "detalle": { } } }
```

`signature` y `nonce` **no** se reenvían al navegador.
En la demo actual, `/ws/live` exige sesión y solo transmite telemetría y alertas de las unidades asignadas.
Los eventos `security_event` se mantienen en el contrato, pero no se entregan a ningún usuario hasta definir
su autorización y sanitización.

## 6. Versionado

Cambios incompatibles → nuevo tópico `volvo/buses/{bus_id}/telemetry/v2` y nuevo `$id` en el schema. Nunca se
modifica v1 en sitio una vez desplegados dispositivos.
