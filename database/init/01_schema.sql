-- 01_schema.sql — Esquema base de telemetría de carrocería (sin datos personales: minimización)
\set ON_ERROR_STOP on

REVOKE ALL ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA IF NOT EXISTS telematica AUTHORIZATION CURRENT_USER;

-- Registro de autobuses autorizados (allow-list). La telemetría de un bus no registrado es rechazada por FK.
CREATE TABLE telematica.buses (
    bus_id      TEXT PRIMARY KEY CHECK (bus_id ~ '^[A-Z0-9][A-Z0-9-]{2,31}$'),
    modelo      TEXT NOT NULL,
    activo      BOOLEAN NOT NULL DEFAULT TRUE,
    alta_en     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Lecturas de sensores. UNIQUE(bus_id, seq) es la última línea de defensa anti-replay.
CREATE TABLE telematica.telemetria (
    id                 BIGSERIAL PRIMARY KEY,
    bus_id             TEXT NOT NULL REFERENCES telematica.buses (bus_id),
    seq                BIGINT NOT NULL CHECK (seq > 0),
    ts_dispositivo     TIMESTAMPTZ NOT NULL,
    ts_recepcion       TIMESTAMPTZ NOT NULL DEFAULT now(),
    nonce              TEXT NOT NULL,
    ac_temp_c          NUMERIC(5,2)  CHECK (ac_temp_c BETWEEN -40 AND 85),
    wc_nivel_pct       NUMERIC(5,2)  CHECK (wc_nivel_pct BETWEEN 0 AND 100),
    wc_puerta_abierta  BOOLEAN,
    luz_interior_lux   NUMERIC(8,1)  CHECK (luz_interior_lux >= 0),
    -- Resto del catálogo (docs/sensores-configurables.md). Todas las columnas de sensores admiten NULL:
    -- cada unidad reporta solo los sensores que tiene instalados.
    cabina_temp_c      NUMERIC(5,2)  CHECK (cabina_temp_c BETWEEN -40 AND 85),
    cabina_humedad_pct NUMERIC(5,2)  CHECK (cabina_humedad_pct BETWEEN 0 AND 100),
    cabina_co2_ppm     NUMERIC(7,1)  CHECK (cabina_co2_ppm BETWEEN 0 AND 10000),
    wc_agua_pct        NUMERIC(5,2)  CHECK (wc_agua_pct BETWEEN 0 AND 100),
    extintor_presion_ok        BOOLEAN,
    salida_emergencia_abierta  BOOLEAN,
    -- Datos del autobús desde el FMS Gateway (solo escucha); NULL en unidades sin FMS. Ver migrations/003.
    veh_velocidad_kmh    NUMERIC(5,2)  CHECK (veh_velocidad_kmh BETWEEN 0 AND 200),
    veh_motor_rpm        NUMERIC(6,1)  CHECK (veh_motor_rpm BETWEEN 0 AND 5000),
    veh_puertas_abiertas BOOLEAN,
    veh_odometro_km      NUMERIC(11,3) CHECK (veh_odometro_km BETWEEN 0 AND 10000000),
    veh_motor_horas      NUMERIC(10,2) CHECK (veh_motor_horas BETWEEN 0 AND 1000000),
    veh_temp_exterior_c  NUMERIC(6,3)  CHECK (veh_temp_exterior_c BETWEEN -50 AND 80),
    CONSTRAINT telemetria_bus_seq_uq UNIQUE (bus_id, seq)
);
CREATE INDEX telemetria_bus_ts_idx ON telematica.telemetria (bus_id, ts_recepcion DESC);

-- Alertas operativas. Referencian (bus_id, seq) para no requerir INSERT ... RETURNING (que exigiría SELECT).
CREATE TABLE telematica.alertas (
    id          BIGSERIAL PRIMARY KEY,
    bus_id      TEXT NOT NULL REFERENCES telematica.buses (bus_id),
    seq         BIGINT NOT NULL,
    tipo        TEXT NOT NULL,                 -- p.ej. 'ac_temp_alta', 'wc_nivel_bajo'
    severidad   TEXT NOT NULL CHECK (severidad IN ('info', 'advertencia', 'critica')),
    mensaje     TEXT NOT NULL,
    valor       NUMERIC,
    creada_en   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX alertas_bus_ts_idx ON telematica.alertas (bus_id, creada_en DESC);

-- Bitácora de ciberseguridad: append-only (el writer solo tiene INSERT => no puede alterar/borrar evidencia).
CREATE TABLE telematica.eventos_seguridad (
    id           BIGSERIAL PRIMARY KEY,
    ocurrido_en  TIMESTAMPTZ NOT NULL DEFAULT now(),
    tipo         TEXT NOT NULL,                -- ver shared/contracts/README.md §Códigos de rechazo
    severidad    TEXT NOT NULL CHECK (severidad IN ('info', 'advertencia', 'critica')),
    bus_id       TEXT,                         -- puede ser NULL / no confiable (dato reportado por el atacante)
    topico       TEXT,
    detalle      JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX eventos_seguridad_ts_idx ON telematica.eventos_seguridad (ocurrido_en DESC);

-- Semilla: unidades de backend-api/config/assignments.json. `modelo` usa los identificadores del dashboard
-- (frontend-dashboard/src/lib/flota.ts: 9800-4x2, 9800-6x2, 9800-dd).
INSERT INTO telematica.buses (bus_id, modelo) VALUES
    ('VOLVO-9800-01', '9800-4x2'),
    ('VOLVO-9800-02', '9800-dd'),
    ('VOLVO-9800-03', '9800-6x2');
