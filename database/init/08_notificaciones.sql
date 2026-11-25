-- Suscripciones a notificaciones push del navegador (docs/notificaciones.md). Idempotente: en una BD
-- existente aplicar este archivo con psql (ver docs/ejecucion-local.md §7).
\set ON_ERROR_STOP on

CREATE TABLE IF NOT EXISTS telematica.push_suscripciones (
    id             BIGSERIAL PRIMARY KEY,
    sujeto         TEXT NOT NULL,                 -- subject de OIDC del usuario
    rol            TEXT NOT NULL CHECK (rol IN ('tecnico', 'responsable', 'chofer')),
    endpoint       TEXT NOT NULL UNIQUE CHECK (length(endpoint) <= 1024),
    p256dh         TEXT NOT NULL CHECK (length(p256dh) <= 256),
    auth           TEXT NOT NULL CHECK (length(auth) <= 256),
    creada_en      TIMESTAMPTZ NOT NULL DEFAULT now(),
    actualizada_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_suscripciones_sujeto_idx ON telematica.push_suscripciones (sujeto);

-- El backend administra las suscripciones (alta, baja y limpieza de las que el navegador revocó).
GRANT SELECT, INSERT, UPDATE, DELETE ON telematica.push_suscripciones TO telemetry_writer;
GRANT UPDATE ON SEQUENCE telematica.push_suscripciones_id_seq TO telemetry_writer;
