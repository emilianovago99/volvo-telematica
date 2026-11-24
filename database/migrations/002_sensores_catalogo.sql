-- 002_sensores_catalogo.sql — Para BD creadas antes del catálogo completo de sensores
-- (docs/sensores-configurables.md). Agrega a telematica.telemetria las 6 columnas que 01_schema.sql ya
-- crea en instalaciones nuevas, con los mismos CHECK de rango. Idempotente y sin pérdida de datos:
-- las lecturas anteriores quedan con NULL en las columnas nuevas (la unidad no reportaba ese sensor).
--
--   docker compose exec -T database psql -v ON_ERROR_STOP=1 -U volvo_admin -d volvo_telemetry \
--     < database/migrations/002_sensores_catalogo.sql
\set ON_ERROR_STOP on

ALTER TABLE telematica.telemetria
    ADD COLUMN IF NOT EXISTS cabina_temp_c      NUMERIC(5,2) CHECK (cabina_temp_c BETWEEN -40 AND 85),
    ADD COLUMN IF NOT EXISTS cabina_humedad_pct NUMERIC(5,2) CHECK (cabina_humedad_pct BETWEEN 0 AND 100),
    ADD COLUMN IF NOT EXISTS cabina_co2_ppm     NUMERIC(7,1) CHECK (cabina_co2_ppm BETWEEN 0 AND 10000),
    ADD COLUMN IF NOT EXISTS wc_agua_pct        NUMERIC(5,2) CHECK (wc_agua_pct BETWEEN 0 AND 100),
    ADD COLUMN IF NOT EXISTS extintor_presion_ok       BOOLEAN,
    ADD COLUMN IF NOT EXISTS salida_emergencia_abierta BOOLEAN;
