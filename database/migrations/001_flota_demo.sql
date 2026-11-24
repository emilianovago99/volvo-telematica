-- 001_flota_demo.sql — Para BD creadas antes de esta migración (los scripts de init/ solo corren
-- con el volumen vacío). Idempotente: se puede ejecutar varias veces.
--
--   docker compose exec -T database psql -v ON_ERROR_STOP=1 -U volvo_admin -d volvo_telemetry \
--     < database/migrations/001_flota_demo.sql
\set ON_ERROR_STOP on

INSERT INTO telematica.buses (bus_id, modelo) VALUES
    ('VOLVO-9800-01', '9800-4x2'),
    ('VOLVO-9800-02', '9800-dd'),
    ('VOLVO-9800-03', '9800-6x2')
ON CONFLICT (bus_id) DO UPDATE SET modelo = EXCLUDED.modelo
WHERE telematica.buses.modelo = 'Volvo 9800';
