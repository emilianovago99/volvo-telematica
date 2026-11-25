import { motion } from "motion/react";
import { useState } from "react";
import { formatRelativo } from "../lib/format";
import { StatusChip, type UnitStatus } from "./Status";
import { Segmented } from "./ui/motion";

/** Color del filo izquierdo de cada tarjeta (refuerza el chip de estado, que lleva el texto). */
const FILO: Record<UnitStatus, string> = { normal: "bg-ok", atencion: "bg-warn", sin_datos: "bg-line" };

export interface UnitItem {
  id: string;
  status: UnitStatus;
  stale: boolean; // la última lectura ya no es reciente
  ultima?: string; // ISO de la última lectura
  alertas: number;
  sensores: number; // sensores que reporta la unidad
  modelo: string; // p. ej. "9800 DD · 2 pisos"
}

type Filtro = "todas" | "atencion" | "sin_conexion";

const sinConexion = (u: UnitItem) => u.stale || u.status === "sin_datos";

/** Resumen de la flota + filtros + selector de unidades en tarjetas (scroll horizontal si no caben). */
export function UnitSwitcher({
  units,
  selected,
  onSelect,
  now,
}: {
  units: UnitItem[];
  selected: string | undefined;
  onSelect: (id: string) => void;
  now: number;
}) {
  const [filtro, setFiltro] = useState<Filtro>("todas");

  if (units.length === 0) {
    return <p className="text-sm text-muted">Tu cuenta no tiene unidades asignadas.</p>;
  }

  const nAtencion = units.filter((u) => u.status === "atencion").length;
  const nSinConexion = units.filter(sinConexion).length;
  const visibles = units.filter((u) =>
    filtro === "atencion" ? u.status === "atencion" : filtro === "sin_conexion" ? sinConexion(u) : true,
  );

  const FILTROS: { id: Filtro; label: string; n: number }[] = [
    { id: "todas", label: "Todas", n: units.length },
    { id: "atencion", label: "Con atención", n: nAtencion },
    { id: "sin_conexion", label: "Sin datos recientes", n: nSinConexion },
  ];

  return (
    <div className="space-y-3">
      {units.length > 1 && (
        <Segmented
          options={FILTROS.map((f) => ({ id: f.id, label: f.label, n: f.n }))}
          value={filtro}
          onChange={setFiltro}
          label="Filtrar unidades"
          layoutId="unit-filter"
          size="sm"
        />
      )}

      {visibles.length === 0 ? (
        <p className="rounded-xl border border-dashed border-line px-4 py-5 text-sm text-muted">
          Ninguna unidad coincide con este filtro.
        </p>
      ) : (
        <div role="group" aria-label="Unidades" className="-mx-4 flex gap-3 overflow-x-auto px-4 pb-2 pt-1 sm:mx-0 sm:px-0">
          {visibles.map((u) => {
            const active = u.id === selected;
            return (
              <motion.button
                key={u.id}
                layout="position"
                onClick={() => onSelect(u.id)}
                aria-pressed={active}
                whileHover={{ y: -2 }}
                whileTap={{ scale: 0.98 }}
                className={`relative w-64 shrink-0 overflow-hidden rounded-2xl border bg-surface p-4 pl-5 text-left shadow-[var(--shadow-card)] transition-[border-color,box-shadow] duration-200 hover:shadow-[var(--shadow-raised)] ${
                  active ? "border-transparent" : "border-line"
                }`}
              >
                <span aria-hidden className={`absolute inset-y-3 left-0 w-1 rounded-r-full ${FILO[u.status]}`} />
                {active && (
                  <motion.span
                    layoutId="unit-active"
                    aria-hidden
                    className="pointer-events-none absolute inset-0 rounded-2xl ring-2 ring-accent ring-inset"
                  />
                )}
                <span className="flex items-center justify-between gap-2">
                  <span className="tabular truncate text-sm font-semibold text-ink">{u.id}</span>
                  <StatusChip status={u.status} />
                </span>
                <span className="mt-1 block text-xs text-subtle">{u.modelo}</span>
                <span className="mt-3 block border-t border-line/70 pt-2.5 text-xs text-muted">
                  {u.ultima ? (
                    u.stale ? (
                      <span className="font-medium text-warn">Sin datos recientes · {formatRelativo(u.ultima, now)}</span>
                    ) : (
                      `Actualizado ${formatRelativo(u.ultima, now)}`
                    )
                  ) : (
                    "Esperando primer mensaje"
                  )}
                </span>
                <span className="mt-1 flex items-center gap-2 text-xs text-subtle">
                  <span>{u.ultima ? `${u.sensores} ${u.sensores === 1 ? "sensor" : "sensores"}` : "Sensores sin reportar"}</span>
                  {u.alertas > 0 && (
                    <span className="tabular rounded-full bg-warn-soft px-1.5 py-px font-medium text-warn">
                      {u.alertas} {u.alertas === 1 ? "alerta" : "alertas"}
                    </span>
                  )}
                </span>
              </motion.button>
            );
          })}
        </div>
      )}
    </div>
  );
}
