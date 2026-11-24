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

## Estado actual

| Capa | ¿Soporta unidades con sensores distintos? |
|---|---|
| Base de datos (`telematica.telemetria`) | ✅ Columnas de sensores ya aceptan `NULL`. |
| Firma HMAC | ✅ Se calcula sobre el JSON recibido: omitir una clave no rompe la verificación. |
| Dashboard | ✅ Muestra solo los sensores que reporta cada unidad (tarjetas, pestañas de tendencias, etiquetas y zonas del 3D; sin sensores del sanitario no dibuja la cabina). El modo demo simula una flota mixta para revisarlo. |
| Contrato (`telemetry.schema.json`, `contracts.py`) | ❌ **Exige los 4 sensores.** Un urbano sin sanitario sería rechazado con `esquema_invalido`. |
| Dispositivo (`edge-device/volvo_edge/sensors.py`) | ❌ `Lectura` tiene los 4 campos obligatorios. |

## Cambio de contrato propuesto (pendiente, no aplicado)

Toca código de seguridad compartido; debe hacerse en un PR propio revisado por Backend y Edge.

1. **`shared/contracts/telemetry.schema.json`** — en `sensores`: quitar `"required"` y añadir `"minProperties": 1`
   (se mantiene `"additionalProperties": false`). Añadir un vector de prueba con un subconjunto de sensores.
2. **`backend-api/app/contracts.py`** — campos de `Sensores` opcionales (`... | None = None`) y un
   `model_validator` que exija al menos uno. Al difundir por `/ws/live`, serializar con `exclude_none=True`.
3. **`edge-device/volvo_edge/sensors.py`** — campos de `Lectura` opcionales; `as_payload()` omite los `None`.
   La lista de sensores habilitados se lee de la configuración del dispositivo, p. ej.
   `/etc/volvo-edge/sensores.toml`:
   ```toml
   habilitados = ["ac_temp_c", "luz_interior_lux"]   # urbano sin sanitario
   ```
4. **`backend-api/app/alerts/rules.py`** — evaluar cada regla solo si su sensor viene en la lectura.

## Procedimientos

### Quitar un sensor de una unidad
1. En el dispositivo, quitarlo de `habilitados` y reiniciar el servicio (`systemctl restart volvo-edge`).
2. Listo: la lectura deja de incluir la clave, la BD guarda `NULL` y el dashboard oculta su tarjeta, su pestaña
   de tendencias y su etiqueta en el 3D.

### Añadir a una unidad un sensor que ya existe en el catálogo
1. Instalar el hardware (sin conexión al CAN/OBD) y su lectura en el MCU.
2. Añadirlo a `habilitados` en el dispositivo y reiniciar el servicio. No requiere cambios de código.

### Añadir un **tipo** de sensor nuevo al catálogo
Checklist del PR (todo en el mismo PR para que contrato, backend y dashboard no se desincronicen):

- [ ] `shared/contracts/telemetry.schema.json`: propiedad nueva con tipo y rango; vector de prueba.
- [ ] `backend-api/app/contracts.py`: campo opcional con el mismo rango.
- [ ] `database/init/` (migración): `ALTER TABLE telematica.telemetria ADD COLUMN <clave> <tipo> CHECK (...)`.
- [ ] `backend-api/app/alerts/rules.py`: umbral y regla de alerta.
- [ ] `edge-device/volvo_edge/sensors.py`: campo en `Lectura` y lectura desde el MCU.
- [ ] `frontend-dashboard/src/types/telemetry.ts`: campo opcional en `Sensores`.
- [ ] `frontend-dashboard/src/lib/sensors.ts`: entrada en `SENSORS` (etiqueta, unidad, rango, límites),
      umbral en `THRESHOLDS`, y casos en `estadoSensor` / `formatValor`.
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
