-- 003_vehiculo_fms.sql — Datos del autobús leídos del FMS Gateway de Volvo (ACEA Bus FMS v4), en solo escucha.
-- Bloque opcional `vehiculo` del contrato (shared/contracts/README.md §2). Mismos rangos que el contrato.
-- Idempotente y sin pérdida de datos: las lecturas anteriores (y las de unidades sin FMS) quedan en NULL.
-- telemetry_writer ya tiene INSERT sobre la tabla completa (02_roles.sql), así que cubre las columnas nuevas.
--
--   docker compose exec -T database psql -v ON_ERROR_STOP=1 -U volvo_admin -d volvo_telemetry \
--     < database/migrations/003_vehiculo_fms.sql
\set ON_ERROR_STOP on

ALTER TABLE telematica.telemetria
    ADD COLUMN IF NOT EXISTS veh_velocidad_kmh   NUMERIC(5,2)  CHECK (veh_velocidad_kmh BETWEEN 0 AND 200),
    ADD COLUMN IF NOT EXISTS veh_motor_rpm       NUMERIC(6,1)  CHECK (veh_motor_rpm BETWEEN 0 AND 5000),
    ADD COLUMN IF NOT EXISTS veh_puertas_abiertas BOOLEAN,
    ADD COLUMN IF NOT EXISTS veh_odometro_km     NUMERIC(11,3) CHECK (veh_odometro_km BETWEEN 0 AND 10000000),
    ADD COLUMN IF NOT EXISTS veh_motor_horas     NUMERIC(10,2) CHECK (veh_motor_horas BETWEEN 0 AND 1000000),
    ADD COLUMN IF NOT EXISTS veh_temp_exterior_c NUMERIC(6,3)  CHECK (veh_temp_exterior_c BETWEEN -50 AND 80);
