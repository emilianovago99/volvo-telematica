import type { ReactNode } from "react";
import { formatDuracion } from "../lib/format";
import { estadoSensor, formatValor, sensoresPresentes, type SensorKey } from "../lib/sensors";
import type { Sensores } from "../types/telemetry";
import {
  IconBulb,
  IconDoor,
  IconDroplet,
  IconExit,
  IconExtinguisher,
  IconTank,
  IconTap,
  IconThermo,
  IconWarning,
  IconWind,
} from "./icons";

const ICON: Record<SensorKey, ReactNode> = {
  ac_temp_c: <IconThermo />,
  wc_nivel_pct: <IconTank />,
  wc_puerta_abierta: <IconDoor />,
  luz_interior_lux: <IconBulb />,
  cabina_temp_c: <IconThermo />,
  cabina_humedad_pct: <IconDroplet />,
  cabina_co2_ppm: <IconWind />,
  wc_agua_pct: <IconTap />,
  extintor_presion_ok: <IconExtinguisher />,
  salida_emergencia_abierta: <IconExit />,
};

/** Indicadores de la última lectura (solo los sensores que reporta la unidad), con rango y estado en texto. */
export function SensorCards({
  sensores,
  puertaSeg,
  stale,
}: {
  sensores: Sensores | undefined;
  puertaSeg: number;
  stale: boolean;
}) {
  const presentes = sensoresPresentes(sensores);
  if (!sensores) return null;
  if (presentes.length === 0) {
    return <p className="rounded-lg bg-canvas px-3 py-2 text-sm text-muted">Esta unidad no reporta sensores de carrocería.</p>;
  }
  return (
    <dl className={`grid grid-cols-2 gap-3 ${stale ? "opacity-60" : ""}`}>
      {presentes.map((m) => {
        const atencion = !!sensores && estadoSensor(m.key, sensores, puertaSeg) === "atencion";
        const nota =
          m.key === "wc_puerta_abierta" && puertaSeg > 0 ? `Abierta hace ${formatDuracion(puertaSeg)}` : `Rango ${m.rango}`;
        return (
          <div
            key={m.key}
            className={`rounded-xl border bg-surface p-4 ${atencion ? "border-warn/40" : "border-line"}`}
          >
            <dt className="flex items-center gap-2 text-sm text-muted">
              <span className={`grid size-7 place-items-center rounded-lg ${atencion ? "bg-warn-soft text-warn" : "bg-canvas text-subtle"}`}>
                {ICON[m.key]}
              </span>
              <span className="truncate">{m.label}</span>
            </dt>
            <dd className="mt-3">
              <span className="tabular text-2xl font-semibold tracking-tight text-ink">
                {sensores ? formatValor(m.key, sensores) : "—"}
              </span>
              {sensores && m.unit && <span className="ml-1 text-sm text-muted">{m.unit}</span>}

              {m.key === "wc_nivel_pct" && sensores.wc_nivel_pct != null && (
                <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-canvas" aria-hidden>
                  <span
                    className={`block h-full rounded-full ${atencion ? "bg-warn" : "bg-accent"}`}
                    style={{ width: `${Math.min(100, Math.max(0, sensores.wc_nivel_pct))}%` }}
                  />
                </span>
              )}

              <span className={`mt-2 flex items-center gap-1 text-xs ${atencion ? "font-medium text-warn" : "text-subtle"}`}>
                {atencion && <IconWarning width={12} height={12} />}
                {atencion ? "Fuera de rango" : nota}
              </span>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
