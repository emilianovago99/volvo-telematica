-- 07_biblioteca_estilos.sql — Biblioteca de estilos con nombre para el gemelo 3D.
--   estilos_biblioteca: estilos con nombre. empresa_id NULL = para todas las empresas (los crea un técnico);
--                       con empresa = solo esa empresa (los crea su responsable o un técnico).
--   estilos.estilo_id:  qué estilo usa cada unidad / empresa (NULL = hereda: unidad → empresa → predeterminado).
--   Eliminar es lógico (eliminado_en): el rol de la aplicación no tiene DELETE y el historial se conserva.
--   Cada creación, edición, renombre, eliminación o restauración queda en estilos_biblioteca_historial.
--
-- Migra las personalizaciones de 06_estilos.sql (columna estilo JSONB) a estilos con nombre.
-- Idempotente: corre con init/ en una BD nueva y en cada despliegue / make migrar.
\set ON_ERROR_STOP on

CREATE TABLE IF NOT EXISTS telematica.estilos_biblioteca (
    id              BIGSERIAL PRIMARY KEY,
    nombre          TEXT NOT NULL CHECK (char_length(nombre) BETWEEN 1 AND 60 AND nombre !~ '[[:cntrl:]]'),
    empresa_id      TEXT CHECK (empresa_id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
    estilo          JSONB NOT NULL CHECK (jsonb_typeof(estilo) = 'object'),
    origen          TEXT UNIQUE,              -- solo para la migración: 'empresa:<id>' o 'bus:<id>'
    creado_en       TIMESTAMPTZ NOT NULL DEFAULT now(),
    creado_por      TEXT NOT NULL,
    actualizado_en  TIMESTAMPTZ NOT NULL DEFAULT now(),
    actualizado_por TEXT NOT NULL,
    eliminado_en    TIMESTAMPTZ
);
-- Nombre único (sin distinguir mayúsculas) dentro de su ámbito, entre los estilos vigentes.
CREATE UNIQUE INDEX IF NOT EXISTS estilos_biblioteca_nombre_uq
    ON telematica.estilos_biblioteca (lower(nombre), coalesce(empresa_id, ''))
    WHERE eliminado_en IS NULL;

CREATE TABLE IF NOT EXISTS telematica.estilos_biblioteca_historial (
    id            BIGSERIAL PRIMARY KEY,
    estilo_id     BIGINT NOT NULL REFERENCES telematica.estilos_biblioteca (id),
    accion        TEXT NOT NULL CHECK (accion IN ('crear', 'editar', 'renombrar', 'eliminar', 'restaurar')),
    cambiado_en   TIMESTAMPTZ NOT NULL DEFAULT now(),
    cambiado_por  TEXT NOT NULL,
    sujeto        TEXT NOT NULL,
    nombre        TEXT NOT NULL,
    estilo        JSONB NOT NULL               -- estado completo DESPUÉS del cambio (permite restaurar)
);
CREATE INDEX IF NOT EXISTS estilos_biblioteca_historial_idx
    ON telematica.estilos_biblioteca_historial (estilo_id, cambiado_en DESC);

ALTER TABLE telematica.estilos
    ADD COLUMN IF NOT EXISTS estilo_id BIGINT REFERENCES telematica.estilos_biblioteca (id);

-- ---- Migración de personalizaciones sueltas (06) a estilos con nombre (una sola vez por unidad/empresa).
-- Las de empresa quedan como estilo de esa empresa; las de unidad, para todas las empresas (la relación
-- unidad → empresa vive en assignments.json, no en la BD). Un técnico puede reasignarlas después.
INSERT INTO telematica.estilos_biblioteca (nombre, empresa_id, estilo, origen, creado_por, actualizado_por)
SELECT 'Estilo de ' || e.ref,
       CASE WHEN e.ambito = 'empresa' THEN e.ref END,
       e.estilo,
       e.ambito || ':' || e.ref,
       e.actualizado_por,
       e.actualizado_por
FROM telematica.estilos e
WHERE e.estilo IS NOT NULL AND e.estilo_id IS NULL
ON CONFLICT (origen) DO NOTHING;

UPDATE telematica.estilos e
SET estilo_id = b.id
FROM telematica.estilos_biblioteca b
WHERE e.estilo IS NOT NULL AND e.estilo_id IS NULL AND b.origen = e.ambito || ':' || e.ref;

INSERT INTO telematica.estilos_biblioteca_historial (estilo_id, accion, cambiado_por, sujeto, nombre, estilo)
SELECT b.id, 'crear', b.creado_por, 'migracion', b.nombre, b.estilo
FROM telematica.estilos_biblioteca b
WHERE b.origen IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM telematica.estilos_biblioteca_historial h WHERE h.estilo_id = b.id);

-- ---- Permisos (sin DELETE: eliminar es lógico)
GRANT SELECT, INSERT, UPDATE ON telematica.estilos_biblioteca TO telemetry_writer;
GRANT INSERT ON telematica.estilos_biblioteca_historial TO telemetry_writer;
GRANT UPDATE ON SEQUENCE telematica.estilos_biblioteca_id_seq,
                         telematica.estilos_biblioteca_historial_id_seq TO telemetry_writer;
GRANT SELECT ON telematica.estilos_biblioteca, telematica.estilos_biblioteca_historial TO dashboard_reader;
-- El escritor necesita leer el historial para restaurar una versión dentro de la misma transacción.
GRANT SELECT ON telematica.estilos_biblioteca_historial TO telemetry_writer;
