-- 02_roles.sql — Roles con principio de menor privilegio.
-- Los roles se crean NOLOGIN; 03_set_passwords.sh les asigna contraseña (desde secrets) y LOGIN.
\set ON_ERROR_STOP on

CREATE ROLE telemetry_writer NOLOGIN;
CREATE ROLE dashboard_reader NOLOGIN;

DO $$
BEGIN
    EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database());
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO telemetry_writer, dashboard_reader', current_database());
END
$$;

GRANT USAGE ON SCHEMA telematica TO telemetry_writer, dashboard_reader;

-- telemetry_writer: SOLO INSERT en tablas de ingesta + UPDATE en sus secuencias (nextval de BIGSERIAL).
-- Sin SELECT, sin UPDATE/DELETE de filas => no puede leer histórico ni borrar la bitácora.
GRANT INSERT ON telematica.telemetria, telematica.alertas, telematica.eventos_seguridad TO telemetry_writer;
GRANT UPDATE ON SEQUENCE telematica.telemetria_id_seq,
                         telematica.alertas_id_seq,
                         telematica.eventos_seguridad_id_seq TO telemetry_writer;

-- dashboard_reader: SOLO SELECT, y sesiones forzadas a solo-lectura.
GRANT SELECT ON ALL TABLES IN SCHEMA telematica TO dashboard_reader;
ALTER DEFAULT PRIVILEGES IN SCHEMA telematica GRANT SELECT ON TABLES TO dashboard_reader;
ALTER ROLE dashboard_reader SET default_transaction_read_only = on;

-- Endurecimiento común
ALTER ROLE telemetry_writer SET search_path = telematica;
ALTER ROLE dashboard_reader SET search_path = telematica;
ALTER ROLE telemetry_writer SET statement_timeout = '5s';
ALTER ROLE dashboard_reader SET statement_timeout = '10s';
ALTER ROLE telemetry_writer CONNECTION LIMIT 10;
ALTER ROLE dashboard_reader CONNECTION LIMIT 20;
