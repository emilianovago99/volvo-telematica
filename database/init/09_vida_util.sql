-- 09_vida_util.sql — Componentes instalados y su vida útil (vista Posventa).
-- Idempotente: lo aplica la inicialización y también `make migrar` / el despliegue sobre BD existentes.
--
-- Cada fila es UN sensor físico instalado en una unidad. Al reemplazarlo se marca `retirado_en` y se inserta
-- una fila nueva (el uso vuelve a 0): así queda la historia de cuántas veces se cambió cada sensor.
-- El uso se calcula desde la telemetría a partir de `instalado_en`; `uso_inicial` es el uso que el sensor ya
-- traía antes de registrarse en el sistema (en unidades de `unidad`).
\set ON_ERROR_STOP on

CREATE TABLE IF NOT EXISTS telematica.componentes (
    id            BIGSERIAL PRIMARY KEY,
    bus_id        TEXT NOT NULL REFERENCES telematica.buses (bus_id),
    sensor        TEXT NOT NULL CHECK (sensor IN ('ac_temp_c', 'wc_nivel_pct', 'wc_puerta_abierta')),
    modelo        TEXT NOT NULL CHECK (length(modelo) BETWEEN 1 AND 40),
    unidad        TEXT NOT NULL CHECK (unidad IN ('horas', 'lecturas', 'ciclos')),
    vida_nominal  NUMERIC(12,1) NOT NULL CHECK (vida_nominal > 0),
    uso_inicial   NUMERIC(12,1) NOT NULL DEFAULT 0 CHECK (uso_inicial >= 0),
    instalado_en  TIMESTAMPTZ NOT NULL DEFAULT now(),
    retirado_en   TIMESTAMPTZ,
    registrado_por TEXT,
    CHECK (retirado_en IS NULL OR retirado_en >= instalado_en)
);
-- Un solo componente activo por unidad y sensor.
CREATE UNIQUE INDEX IF NOT EXISTS componentes_activo_uq
    ON telematica.componentes (bus_id, sensor) WHERE retirado_en IS NULL;

-- El backend escribe con telemetry_writer: registra reemplazos (INSERT + marcar retirado_en). Sin DELETE.
GRANT SELECT, INSERT ON telematica.componentes TO telemetry_writer;
GRANT UPDATE (retirado_en) ON telematica.componentes TO telemetry_writer;
GRANT UPDATE ON SEQUENCE telematica.componentes_id_seq TO telemetry_writer;
GRANT SELECT ON telematica.componentes TO dashboard_reader;
