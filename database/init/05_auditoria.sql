-- Auditoría de acciones de la aplicación. En una BD existente aplicar este archivo con psql.
\set ON_ERROR_STOP on

CREATE TABLE IF NOT EXISTS telematica.auditoria (
    id BIGSERIAL PRIMARY KEY,
    ocurrido_en TIMESTAMPTZ NOT NULL DEFAULT now(),
    sujeto TEXT,
    usuario TEXT,
    rol TEXT,
    accion TEXT NOT NULL,
    recurso TEXT NOT NULL,
    estado INTEGER NOT NULL,
    detalle JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS auditoria_fecha_idx ON telematica.auditoria (ocurrido_en DESC, id DESC);
CREATE INDEX IF NOT EXISTS auditoria_usuario_idx ON telematica.auditoria (usuario, id DESC);
GRANT INSERT ON telematica.auditoria TO telemetry_writer;
GRANT UPDATE ON SEQUENCE telematica.auditoria_id_seq TO telemetry_writer;
GRANT SELECT ON telematica.auditoria TO dashboard_reader;
