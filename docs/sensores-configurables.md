# Sensores configurables por unidad

No todas las unidades tienen los mismos sensores: un urbano no tiene sanitario, otra unidad puede tener solo
iluminación, y en el futuro habrá tipos nuevos (p. ej. ocupación o calidad de aire). Este documento separa dos
conceptos y explica cómo **añadir o quitar** sensores de punta a punta.

| Concepto | Qué es | Dónde vive | Quién lo cambia |
|---|---|---|---|
| **Catálogo** | Los *tipos* de sensor que el sistema entiende (clave, unidad, rango, umbrales, zona del autobús) | Contrato + código | PR revisado (afecta seguridad) |
| **Instalación** | Qué tipos del catálogo tiene **cada unidad** | Configuración del dispositivo (y a futuro, BD) | Operación / taller |

El catálogo es **cerrado** a propósito: el backend rechaza claves desconocidas (`extra="forbid"`) para cumplir
minimización de datos y que un dispositivo comprometido no pueda inyectar campos arbitrarios.

## Catálogo (contrato v1.1)

| Clave | Qué mide | Tipo / rango | Atención si… | Prototipo |
|---|---|---|---|---|
| `ac_temp_c` | Temperatura en la salida del A/C | número, −40–85 °C | fuera de 16–28 °C | ✅ |
| `wc_nivel_pct` | Nivel del tanque del sanitario | número, 0–100 % | < 15 % | ✅ |
| `wc_puerta_abierta` | Puerta del sanitario | booleano | abierta > 10 min | ✅ |
| `luz_interior_lux` | Iluminación interior | número, 0–100 000 lx | < 50 lx | — |
| `cabina_temp_c` | Temperatura ambiente de cabina | número, −40–85 °C | fuera de 16–30 °C | — |
| `cabina_humedad_pct` | Humedad relativa de cabina | número, 0–100 % | fuera de 30–70 % | — |
| `cabina_co2_ppm` | CO₂ (ventilación) | número, 0–10 000 ppm | > 1200 ppm | — |
| `wc_agua_pct` | Agua limpia del lavabo | número, 0–100 % | < 15 % | — |
| `extintor_presion_ok` | Manómetro del extintor en verde | booleano | `false` | — |
| `salida_emergencia_abierta` | Escotilla de emergencia | booleano | `true` | — |

**El prototipo (Arduino UNO Q) envía solo `ac_temp_c`, `wc_nivel_pct` y `wc_puerta_abierta`.** El resto del
catálogo está listo de punta a punta (contrato, BD, dashboard y 3D) para cuando se instale el hardware.

## Qué cambió en cada capa

| Capa | Cambio |
|---|---|
| Contrato (`shared/contracts/telemetry.schema.json`) | `sensores` sin `required`, con `minProperties: 1`; sigue `additionalProperties: false`. Vector nuevo `telemetry_valid_prototipo.json` (3 sensores, firmado). |
| Backend (`app/contracts.py`) | Campos opcionales; rechaza lectura vacía, `null` explícito y claves fuera del catálogo (`esquema_invalido`). `Sensores.instalados()` devuelve solo los presentes. La difusión por `/ws/live` omite los ausentes (`exclude_none`). |
| Alertas (`app/alerts/rules.py`) | Umbrales de los sensores nuevos. Las reglas siguen pendientes (TODO del equipo Backend); cada una debe evaluarse solo si su sensor viene en la lectura. |
| Base de datos (`01_schema.sql`) | 6 columnas nuevas, todas con `CHECK` de rango y admitiendo `NULL`. En una BD existente aplica `database/migrations/002_sensores_catalogo.sql` (idempotente, sin perder datos); en una nueva, `01_schema.sql` ya las crea. |
| Dispositivo (`volvo_edge/sensors.py`) | `CATALOGO`, `PROTOTIPO` y `EDGE_SENSORES`; `Lectura` con campos opcionales; el simulador genera solo los habilitados. Una clave desconocida impide arrancar. |
| Dashboard | Catálogo guiado por datos en `lib/sensors.ts`; tarjetas, tendencias (booleanos como escalón) y 3D (cabina, extintor, escotilla) solo para lo que reporta cada unidad. |
| Pruebas | `backend-api/tests/test_sensores.py` y `edge-device/tests/test_sensors.py` (incluye que el catálogo del edge coincida con el contrato). |

## Procedimientos

### Quitar un sensor de una unidad
1. En el dispositivo, quitarlo de `EDGE_SENSORES` (unit de systemd) y reiniciar el servicio
   (`systemctl daemon-reload && systemctl restart volvo-edge`).
2. Listo: la lectura deja de incluir la clave, la BD guarda `NULL` y el dashboard oculta su tarjeta, su pestaña
   de tendencias y su etiqueta en el 3D.

### Añadir a una unidad un sensor que ya existe en el catálogo
1. Instalar el hardware (sin conexión al CAN/OBD) y su lectura en el MCU.
2. Añadirlo a `EDGE_SENSORES` en el dispositivo y reiniciar el servicio. No requiere cambios de código.

### Añadir un **tipo** de sensor nuevo al catálogo
Checklist del PR (todo en el mismo PR para que contrato, backend y dashboard no se desincronicen):

- [ ] `shared/contracts/telemetry.schema.json`: propiedad nueva con tipo y rango; vector de prueba.
- [ ] `backend-api/app/contracts.py`: campo opcional con el mismo rango.
- [ ] `database/init/` (migración): `ALTER TABLE telematica.telemetria ADD COLUMN <clave> <tipo> CHECK (...)`.
- [ ] `backend-api/app/alerts/rules.py`: umbral y regla de alerta.
- [ ] `edge-device/volvo_edge/sensors.py`: clave en `CATALOGO`, campo en `Lectura` y lectura desde el MCU.
- [ ] `frontend-dashboard/src/types/telemetry.ts`: campo opcional en `Sensores`.
- [ ] `frontend-dashboard/src/lib/sensors.ts`: umbral en `THRESHOLDS` y una entrada en `SENSORS`
      (etiqueta, zona, tipo, unidad o textos, rango, límites y regla `atencion`).
- [ ] `frontend-dashboard/src/components/SensorCards.tsx`: ícono del sensor.
- [ ] `frontend-dashboard/src/components/BusTwin3D.tsx`: zona/etiqueta en el modelo (posición en metros).
- [ ] `docs/`: contrato, modelo de amenazas si el dato es sensible, y este documento.

## Limitación y siguiente paso: registro de instalación

Hoy el dashboard **infiere** qué sensores tiene una unidad a partir de lo que reporta. Consecuencia: si un sensor
instalado **falla y deja de reportarse**, el dashboard simplemente lo oculta en lugar de avisar.

Siguiente paso recomendado: un registro de instalación en la BD y un endpoint de solo lectura:

```sql
CREATE TABLE telematica.bus_sensores (
    bus_id     TEXT NOT NULL REFERENCES telematica.buses (bus_id),
    sensor     TEXT NOT NULL,           -- clave del catálogo, p. ej. 'ac_temp_c'
    zona       TEXT,                    -- p. ej. 'delantera', 'trasera' (para varias instancias)
    activo     BOOLEAN NOT NULL DEFAULT TRUE,
    PRIMARY KEY (bus_id, sensor)
);
```

`GET /api/buses/{bus_id}/sensores` → con eso el dashboard puede distinguir **"no instalado"** (no se muestra)
de **"instalado pero sin lectura"** (se muestra como falla del sensor y genera alerta).

**Varias instancias del mismo tipo** (p. ej. dos zonas de A/C): requiere cambiar `sensores` a una lista de
objetos `{tipo, zona, valor}` en una versión 2 del contrato. No se recomienda para el prototipo.
