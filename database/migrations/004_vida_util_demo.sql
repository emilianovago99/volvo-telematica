-- 004_vida_util_demo.sql — Sensores instalados en la flota demo, con el uso que ya traían.
-- Vida nominal según las hojas técnicas que usa el equipo (DS18B20 25 000 h, HC-SR04 1 000 000 de lecturas,
-- HW-201 300 000 ciclos). El uso previo es ilustrativo, para que la demo muestre los tres estados del semáforo.
-- Idempotente: no toca unidades que ya tienen ese sensor activo (p. ej. tras registrar un reemplazo).
\set ON_ERROR_STOP on

INSERT INTO telematica.componentes (bus_id, sensor, modelo, unidad, vida_nominal, uso_inicial, registrado_por)
SELECT v.bus_id, v.sensor, v.modelo, v.unidad, v.vida_nominal, v.uso_inicial, 'migracion-004'
FROM (VALUES
    ('VOLVO-9800-01', 'ac_temp_c',         'DS18B20', 'horas',      25000,  14200),
    ('VOLVO-9800-01', 'wc_nivel_pct',      'HC-SR04', 'lecturas', 1000000, 548000),
    ('VOLVO-9800-01', 'wc_puerta_abierta', 'HW-201',  'ciclos',    300000, 251400),
    ('VOLVO-9800-02', 'ac_temp_c',         'DS18B20', 'horas',      25000,  22650),
    ('VOLVO-9800-02', 'wc_nivel_pct',      'HC-SR04', 'lecturas', 1000000, 312000),
    ('VOLVO-9800-02', 'wc_puerta_abierta', 'HW-201',  'ciclos',    300000,  96000),
    ('VOLVO-9800-03', 'ac_temp_c',         'DS18B20', 'horas',      25000,   6100),
    ('VOLVO-9800-03', 'wc_nivel_pct',      'HC-SR04', 'lecturas', 1000000, 861000),
    ('VOLVO-9800-03', 'wc_puerta_abierta', 'HW-201',  'ciclos',    300000, 187500)
) AS v (bus_id, sensor, modelo, unidad, vida_nominal, uso_inicial)
JOIN telematica.buses b USING (bus_id)
ON CONFLICT (bus_id, sensor) WHERE retirado_en IS NULL DO NOTHING;
