import { motion } from "motion/react";
import type { ReactNode } from "react";
import { formatDuracion } from "../lib/format";
import { THRESHOLDS as T, estadoSensor, formatValor, sensoresPresentes, type SensorKey } from "../lib/sensors";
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
import { AnimatedNumber, itemReveal, listReveal } from "./ui/motion";

/**
 * Escala visual de cada sensor numérico y su zona aceptable (de los mismos umbrales de lib/sensors.ts).
 * Solo sirve para dibujar la barra de rango; el estado lo sigue decidiendo `estadoSensor`.
 */
const ESCALA: Partial<Record<SensorKey, { min: number; max: number; ok: [number, number] }>> = {
  ac_temp_c: { min: 10, max: 36, ok: [T.ac_temp_min_c, T.ac_temp_max_c] },
  wc_nivel_pct: { min: 0, max: 100, ok: [T.wc_nivel_min_pct, 100] },
  luz_interior_lux: { min: 0, max: 400, ok: [T.luz_min_lux, 400] },
  cabina_temp_c: { min: 10, max: 38, ok: [T.cabina_temp_min_c, T.cabina_temp_max_c] },
  cabina_humedad_pct: { min: 0, max: 100, ok: [T.cabina_humedad_min_pct, T.cabina_humedad_max_pct] },
  cabina_co2_ppm: { min: 400, max: 2000, ok: [400, T.cabina_co2_max_ppm] },
  wc_agua_pct: { min: 0, max: 100, ok: [T.wc_agua_min_pct, 100] },
};
const pct = (v: number, min: number, max: number) => Math.min(100, Math.max(0, ((v - min) / (max - min)) * 100));

/** Pista con la zona aceptable sombreada y un marcador en el valor actual (decorativa: el texto ya lo dice). */
function RangeBar({ k, valor, atencion }: { k: SensorKey; valor: number; atencion: boolean }) {
  const e = ESCALA[k];
  if (!e) return null;
  const a = pct(e.ok[0], e.min, e.max);
  const b = pct(e.ok[1], e.min, e.max);
  const x = pct(valor, e.min, e.max);
  return (
    <span aria-hidden className="relative mt-3 block h-1.5 rounded-full bg-chrome">
      <span className="absolute inset-y-0 rounded-full bg-ok/25" style={{ left: `${a}%`, width: `${b - a}%` }} />
      <motion.span
        className={`absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_1px_3px_rgb(11_27_63/0.35)] ${
          atencion ? "bg-warn" : "bg-accent"
        }`}
        initial={false}
        animate={{ left: `${x}%` }}
        transition={{ type: "spring", stiffness: 160, damping: 22 }}
      />
    </span>
  );
}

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
    <motion.dl
      variants={listReveal}
      initial="hidden"
      animate="shown"
      className={`grid grid-cols-2 gap-3 transition-opacity duration-300 ${stale ? "opacity-60" : ""}`}
    >
      {presentes.map((m) => {
        const atencion = !!sensores && estadoSensor(m.key, sensores, puertaSeg) === "atencion";
        const nota =
          m.key === "wc_puerta_abierta" && puertaSeg > 0 ? `Abierta hace ${formatDuracion(puertaSeg)}` : `Rango ${m.rango}`;
        const v = sensores[m.key];
        return (
          <motion.div
            key={m.key}
            variants={itemReveal}
            className={`card relative overflow-hidden p-4 transition-[border-color,box-shadow] duration-200 hover:shadow-[var(--shadow-raised)] ${
              atencion ? "border-warn/50" : ""
            }`}
          >
            {/* Filo superior de color: estado de un vistazo (acompañado siempre del texto de abajo) */}
            <span aria-hidden className={`absolute inset-x-0 top-0 h-0.5 ${atencion ? "bg-warn" : "bg-transparent"}`} />
            <dt className="flex items-center gap-2 text-sm text-muted">
              <span
                className={`grid size-8 place-items-center rounded-xl ${
                  atencion ? "bg-warn-soft text-warn" : "bg-accent-soft/70 text-accent"
                }`}
              >
                {ICON[m.key]}
              </span>
              <span className="line-clamp-2 font-medium leading-tight">{m.label}</span>
            </dt>
            <dd className="mt-3">
              <span className="flex items-baseline gap-1">
                <AnimatedNumber
                  value={formatValor(m.key, sensores)}
                  decimales={m.tipo === "numero" ? m.decimales : 0}
                  className="tabular text-[28px] font-semibold leading-none tracking-tight text-ink"
                />
                {m.unit && <span className="text-sm font-medium text-subtle">{m.unit}</span>}
              </span>

              {typeof v === "number" && <RangeBar k={m.key} valor={v} atencion={atencion} />}

              <span className={`mt-2 flex items-center gap-1 text-xs ${atencion ? "font-medium text-warn" : "text-subtle"}`}>
                {atencion && <IconWarning width={12} height={12} />}
                {atencion ? "Fuera de rango" : nota}
              </span>
            </dd>
          </motion.div>
        );
      })}
    </motion.dl>
  );
}
