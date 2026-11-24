-- 04_configuracion_dashboard.sql — Configuración compartida del dashboard:
--   * empresas_perfil: nombre visible, abreviatura y color de cada empresa (solo técnicos los editan).
--   * permisos_vista:  qué paneles ve cada rol (responsable / chofer) de cada empresa (técnico y responsable).
--   * permisos_cuenta: excepciones individuales, siempre acotadas por los permisos de empresa y rol.
-- Cada cambio queda en una tabla de historial append-only.
--
-- Idempotente: en una BD nueva corre con el resto de init/; en una existente se aplica con
--   docker compose exec -T database psql -v ON_ERROR_STOP=1 -U volvo_admin -d volvo_telemetry \
--     < database/init/04_configuracion_dashboard.sql
\set ON_ERROR_STOP on

-- La empresa (id, nombre oficial y unidades) vive en backend-api/config/assignments.json; aquí solo su
-- presentación. NULL = usar el valor por defecto (nombre oficial / abreviatura calculada / color por orden).
CREATE TABLE IF NOT EXISTS telematica.empresas_perfil (
    empresa_id      TEXT PRIMARY KEY CHECK (empresa_id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
    nombre          TEXT CHECK (char_length(nombre) BETWEEN 1 AND 40 AND nombre !~ '[[:cntrl:]]'),
    abrev           TEXT CHECK (abrev ~ '^[A-Z0-9]{1,4}$'),
    color           TEXT CHECK (color IN ('azul', 'naranja', 'aqua', 'amarillo', 'magenta', 'violeta')),
    actualizado_en  TIMESTAMPTZ NOT NULL DEFAULT now(),
    actualizado_por TEXT NOT NULL              -- usuario (preferred_username) que hizo el último cambio
);

-- Historial de cambios: append-only (el backend solo tiene INSERT) => auditoría de quién cambió qué.
CREATE TABLE IF NOT EXISTS telematica.empresas_perfil_historial (
    id            BIGSERIAL PRIMARY KEY,
    empresa_id    TEXT NOT NULL,
    cambiado_en   TIMESTAMPTZ NOT NULL DEFAULT now(),
    cambiado_por  TEXT NOT NULL,              -- preferred_username
    sujeto        TEXT NOT NULL,              -- subject OIDC (identificador estable)
    antes         JSONB NOT NULL,
    despues       JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS empresas_perfil_historial_idx
    ON telematica.empresas_perfil_historial (empresa_id, cambiado_en DESC);

-- telemetry_writer: SELECT/INSERT/UPDATE SOLO en la tabla de presentación (sin DELETE: "restablecer" pone NULL).
-- Las tablas de evidencia (telemetria, alertas, eventos_seguridad) siguen siendo solo-INSERT.
GRANT SELECT, INSERT, UPDATE ON telematica.empresas_perfil TO telemetry_writer;
GRANT INSERT ON telematica.empresas_perfil_historial TO telemetry_writer;
GRANT UPDATE ON SEQUENCE telematica.empresas_perfil_historial_id_seq TO telemetry_writer;
GRANT SELECT ON telematica.empresas_perfil, telematica.empresas_perfil_historial TO dashboard_reader;

-- Permisos de vista por empresa y rol. Sin fila = permisos por defecto (backend-api/app/security/permisos.py).
-- Los técnicos ven todo siempre: no tienen fila.
CREATE TABLE IF NOT EXISTS telematica.permisos_vista (
    empresa_id      TEXT NOT NULL CHECK (empresa_id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
    rol             TEXT NOT NULL CHECK (rol IN ('responsable', 'chofer')),
    widgets         TEXT[] NOT NULL CHECK (cardinality(widgets) <= 32),
    exportar        BOOLEAN NOT NULL,
    actualizado_en  TIMESTAMPTZ NOT NULL DEFAULT now(),
    actualizado_por TEXT NOT NULL,
    PRIMARY KEY (empresa_id, rol)
);

CREATE TABLE IF NOT EXISTS telematica.permisos_vista_historial (
    id            BIGSERIAL PRIMARY KEY,
    empresa_id    TEXT NOT NULL,
    rol           TEXT NOT NULL,
    cambiado_en   TIMESTAMPTZ NOT NULL DEFAULT now(),
    cambiado_por  TEXT NOT NULL,
    sujeto        TEXT NOT NULL,
    antes         JSONB,
    despues       JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS permisos_vista_historial_idx
    ON telematica.permisos_vista_historial (empresa_id, rol, cambiado_en DESC);

GRANT SELECT, INSERT, UPDATE ON telematica.permisos_vista TO telemetry_writer;
GRANT INSERT ON telematica.permisos_vista_historial TO telemetry_writer;
GRANT UPDATE ON SEQUENCE telematica.permisos_vista_historial_id_seq TO telemetry_writer;
GRANT SELECT ON telematica.permisos_vista, telematica.permisos_vista_historial TO dashboard_reader;

-- Excepciones por cuenta. NULL en widgets/exportar significa heredar permisos de empresa y rol.
CREATE TABLE IF NOT EXISTS telematica.permisos_cuenta (
    sujeto          TEXT PRIMARY KEY,
    empresa_id      TEXT NOT NULL CHECK (empresa_id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
    rol             TEXT NOT NULL CHECK (rol IN ('responsable', 'chofer')),
    widgets         TEXT[] CHECK (widgets IS NULL OR cardinality(widgets) <= 32),
    exportar        BOOLEAN,
    actualizado_en  TIMESTAMPTZ NOT NULL DEFAULT now(),
    actualizado_por TEXT NOT NULL,
    CHECK ((widgets IS NULL) = (exportar IS NULL))
);

CREATE TABLE IF NOT EXISTS telematica.permisos_cuenta_historial (
    id            BIGSERIAL PRIMARY KEY,
    sujeto        TEXT NOT NULL,
    empresa_id    TEXT NOT NULL,
    rol           TEXT NOT NULL,
    cambiado_en   TIMESTAMPTZ NOT NULL DEFAULT now(),
    cambiado_por  TEXT NOT NULL,
    editor        TEXT NOT NULL,
    antes         JSONB,
    despues       JSONB
);
CREATE INDEX IF NOT EXISTS permisos_cuenta_historial_idx
    ON telematica.permisos_cuenta_historial (sujeto, cambiado_en DESC);

GRANT SELECT, INSERT, UPDATE ON telematica.permisos_cuenta TO telemetry_writer;
GRANT INSERT ON telematica.permisos_cuenta_historial TO telemetry_writer;
GRANT UPDATE ON SEQUENCE telematica.permisos_cuenta_historial_id_seq TO telemetry_writer;
GRANT SELECT ON telematica.permisos_cuenta, telematica.permisos_cuenta_historial TO dashboard_reader;
