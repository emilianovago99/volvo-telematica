import { formatRelativo } from "../lib/format";
import { StatusChip, type UnitStatus } from "./Status";

export interface UnitItem {
  id: string;
  status: UnitStatus;
  stale: boolean; // la última lectura ya no es reciente
  ultima?: string; // ISO de la última lectura
  alertas: number;
}

/** Selector de unidades en tarjetas horizontales (con scroll en pantallas angostas). */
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
  if (units.length === 0) {
    return <p className="text-sm text-muted">Tu cuenta no tiene unidades asignadas.</p>;
  }
  return (
    <div role="group" aria-label="Unidades" className="-mx-4 flex gap-3 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0">
      {units.map((u) => {
        const active = u.id === selected;
        return (
          <button
            key={u.id}
            onClick={() => onSelect(u.id)}
            aria-pressed={active}
            className={`w-56 shrink-0 rounded-xl border bg-surface p-4 text-left transition-colors duration-200 ${
              active ? "border-accent ring-1 ring-accent" : "border-line hover:border-subtle"
            }`}
          >
            <span className="flex items-center justify-between gap-2">
              <span className="tabular truncate text-sm font-semibold text-ink">{u.id}</span>
              <StatusChip status={u.status} />
            </span>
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
              {u.alertas > 0 && ` · ${u.alertas} ${u.alertas === 1 ? "alerta" : "alertas"}`}
            </span>
          </button>
        );
      })}
    </div>
  );
}
