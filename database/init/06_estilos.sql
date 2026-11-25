-- 06_estilos.sql — Estilo visual (librea) de los autobuses en el gemelo 3D, compartido por todos los usuarios.
--   ambito = 'empresa': estilo de todas las unidades de una empresa.
--   ambito = 'bus':     excepción para una unidad concreta (tiene prioridad sobre el de su empresa).
--   estilo NULL = heredar (unidad → su empresa; empresa → estilo predeterminado del dashboard).
-- Lo editan técnicos (cualquier empresa) y responsables (la suya). Cada cambio queda en el historial.
--
-- Idempotente: corre con init/ en una BD nueva y en cada despliegue (scripts/servidor/desplegar.sh, make migrar).
\set ON_ERROR_STOP on

CREATE TABLE IF NOT EXISTS telematica.estilos (
    ambito          TEXT NOT NULL CHECK (ambito IN ('empresa', 'bus')),
    ref             TEXT NOT NULL CHECK (ref ~ '^[A-Za-z0-9][A-Za-z0-9-]{0,63}$'),
    estilo          JSONB CHECK (estilo IS NULL OR jsonb_typeof(estilo) = 'object'),
    actualizado_en  TIMESTAMPTZ NOT NULL DEFAULT now(),
    actualizado_por TEXT NOT NULL,
    PRIMARY KEY (ambito, ref)
);

CREATE TABLE IF NOT EXISTS telematica.estilos_historial (
    id            BIGSERIAL PRIMARY KEY,
    ambito        TEXT NOT NULL,
    ref           TEXT NOT NULL,
    cambiado_en   TIMESTAMPTZ NOT NULL DEFAULT now(),
    cambiado_por  TEXT NOT NULL,
    sujeto        TEXT NOT NULL,
    antes         JSONB,
    despues       JSONB
);
CREATE INDEX IF NOT EXISTS estilos_historial_idx ON telematica.estilos_historial (ambito, ref, cambiado_en DESC);

GRANT SELECT, INSERT, UPDATE ON telematica.estilos TO telemetry_writer;
GRANT INSERT ON telematica.estilos_historial TO telemetry_writer;
GRANT UPDATE ON SEQUENCE telematica.estilos_historial_id_seq TO telemetry_writer;
GRANT SELECT ON telematica.estilos, telematica.estilos_historial TO dashboard_reader;
