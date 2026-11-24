import { useState } from "react";
import { formatRelativo } from "../lib/format";
import { StatusChip, type UnitStatus } from "./Status";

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
        <div role="group" aria-label="Filtrar unidades" className="flex flex-wrap gap-2">
          {FILTROS.map((f) => (
            <button
              key={f.id}
              aria-pressed={filtro === f.id}
              onClick={() => setFiltro(f.id)}
              className={`inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 text-sm font-medium transition-colors duration-200 ${
                filtro === f.id ? "border-accent bg-accent text-white" : "border-line bg-surface text-muted hover:text-ink"
              }`}
            >
              {f.label}
              <span className="tabular opacity-80">{f.n}</span>
            </button>
          ))}
        </div>
      )}

      {visibles.length === 0 ? (
        <p className="rounded-xl border border-dashed border-line px-4 py-5 text-sm text-muted">
          Ninguna unidad coincide con este filtro.
        </p>
      ) : (
        <div role="group" aria-label="Unidades" className="-mx-4 flex gap-3 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0">
          {visibles.map((u) => {
            const active = u.id === selected;
            return (
              <button
                key={u.id}
                onClick={() => onSelect(u.id)}
                aria-pressed={active}
                className={`w-64 shrink-0 rounded-xl border bg-surface p-4 text-left transition-colors duration-200 ${
                  active ? "border-accent ring-1 ring-accent" : "border-line hover:border-subtle"
                }`}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="tabular truncate text-sm font-semibold text-ink">{u.id}</span>
                  <StatusChip status={u.status} />
                </span>
                <span className="mt-1 block text-xs text-subtle">{u.modelo}</span>
                <span className="mt-2 block text-xs text-muted">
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
                <span className="mt-1 block text-xs text-subtle">
                  {u.ultima ? `${u.sensores} ${u.sensores === 1 ? "sensor" : "sensores"}` : "Sensores sin reportar"}
                  {u.alertas > 0 && ` · ${u.alertas} ${u.alertas === 1 ? "alerta" : "alertas"}`}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
