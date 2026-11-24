import { useId } from "react";
import {
  FILTRO_INICIAL,
  PERIODOS,
  SEVERIDADES,
  filtrosActivos,
  tipoLabel,
  type AlertFilter,
  type Periodo,
} from "../lib/alertFilters";
import { SEVERIDAD_LABEL } from "../lib/sensors";
import type { AlertEvent } from "../types/telemetry";
import { SeverityIcon } from "./AlertList";
import { IconSearch } from "./icons";

const control =
  "h-8 rounded-md border border-line bg-surface px-2 text-sm text-ink transition-colors duration-200 hover:border-subtle focus:border-accent";

/**
 * Barra de filtros de alertas: severidad (varias), periodo, tipo, unidad y búsqueda; más limpiar y exportar.
 * Las opciones de tipo salen de las alertas disponibles, con su conteo.
 */
export function AlertFilters({
  value,
  onChange,
  alerts,
  unidades,
  empresas,
  total,
  onExport,
}: {
  value: AlertFilter;
  onChange: (f: AlertFilter) => void;
  /** Alertas sin filtrar (para las opciones y conteos). */
  alerts: AlertEvent[];
  /** Unidades a elegir; si hay una sola no se muestra el selector. */
  unidades?: string[];
  /** Empresas a elegir (con sus unidades); si hay una sola no se muestra el selector. */
  empresas?: { id: string; nombre: string; buses: string[] }[];
  /** Resultado tras filtrar. */
  total: number;
  onExport?: () => void;
}) {
  const id = useId();
  const set = (patch: Partial<AlertFilter>) => onChange({ ...value, ...patch });
  const activos = filtrosActivos(value);
  // Con una empresa elegida, solo sus unidades.
  const empresaSel = empresas?.find((e) => e.id === value.empresa);
  const unidadesVisibles = empresaSel ? unidades?.filter((u) => empresaSel.buses.includes(u)) : unidades;

  const tipos = new Map<string, number>();
  for (const a of alerts) tipos.set(a.tipo, (tipos.get(a.tipo) ?? 0) + 1);
  // El tipo elegido sigue en la lista aunque ya no tenga alertas en el periodo.
  if (value.tipo && !tipos.has(value.tipo)) tipos.set(value.tipo, 0);

  const toggleSev = (s: (typeof SEVERIDADES)[number]) =>
    set({ severidades: value.severidades.includes(s) ? value.severidades.filter((x) => x !== s) : [...value.severidades, s] });

  return (
    <div className="mb-4 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Severidad" className="inline-flex flex-wrap gap-1 rounded-lg bg-canvas p-1">
          <button
            aria-pressed={value.severidades.length === 0}
            onClick={() => set({ severidades: [] })}
            className={`min-h-7 rounded-md px-2.5 text-sm font-medium transition-colors duration-200 ${
              value.severidades.length === 0 ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"
            }`}
          >
            Todas
          </button>
          {SEVERIDADES.map((s) => {
            const on = value.severidades.includes(s);
            return (
              <button
                key={s}
                aria-pressed={on}
                onClick={() => toggleSev(s)}
                className={`inline-flex min-h-7 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium transition-colors duration-200 ${
                  on ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"
                }`}
              >
                <SeverityIcon severidad={s} />
                {SEVERIDAD_LABEL[s]}
              </button>
            );
          })}
        </div>

        <label className="sr-only" htmlFor={`${id}-periodo`}>Periodo</label>
        <select
          id={`${id}-periodo`}
          className={control}
          value={value.periodo}
          onChange={(e) => set({ periodo: e.target.value as Periodo })}
        >
          {PERIODOS.map((p) => (
            <option key={p.id} value={p.id}>{p.label}</option>
          ))}
        </select>

        <label className="sr-only" htmlFor={`${id}-tipo`}>Tipo de alerta</label>
        <select id={`${id}-tipo`} className={control} value={value.tipo} onChange={(e) => set({ tipo: e.target.value })}>
          <option value="">Todos los tipos</option>
          {[...tipos.entries()]
            .sort((a, b) => b[1] - a[1])
            .map(([t, n]) => (
              <option key={t} value={t}>{`${tipoLabel(t)} (${n})`}</option>
            ))}
        </select>

        {empresas && empresas.length > 1 && (
          <>
            <label className="sr-only" htmlFor={`${id}-empresa`}>Empresa</label>
            <select
              id={`${id}-empresa`}
              className={control}
              value={value.empresa}
              // Al cambiar de empresa se quita la unidad si no pertenece a la nueva.
              onChange={(e) => {
                const emp = empresas.find((x) => x.id === e.target.value);
                set({ empresa: e.target.value, bus: emp && !emp.buses.includes(value.bus) ? "" : value.bus });
              }}
            >
              <option value="">Todas las empresas</option>
              {empresas.map((e) => (
                <option key={e.id} value={e.id}>{e.nombre}</option>
              ))}
            </select>
          </>
        )}

        {unidadesVisibles && unidadesVisibles.length > 1 && (
          <>
            <label className="sr-only" htmlFor={`${id}-bus`}>Unidad</label>
            <select id={`${id}-bus`} className={control} value={value.bus} onChange={(e) => set({ bus: e.target.value })}>
              <option value="">Todas las unidades</option>
              {unidadesVisibles.map((u) => (
                <option key={u} value={u}>{u}</option>
              ))}
            </select>
          </>
        )}

        <div className="relative min-w-[10rem] flex-1 sm:max-w-xs">
          <IconSearch width={16} height={16} className="pointer-events-none absolute left-2 top-2 text-subtle" />
          <label className="sr-only" htmlFor={`${id}-texto`}>Buscar alertas</label>
          <input
            id={`${id}-texto`}
            type="search"
            placeholder="Buscar…"
            value={value.texto}
            onChange={(e) => set({ texto: e.target.value })}
            className={`${control} w-full pl-7`}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
        <span className="tabular" role="status" aria-live="polite">
          {total} {total === 1 ? "alerta" : "alertas"}
          {activos > 0 && ` · ${activos} ${activos === 1 ? "filtro activo" : "filtros activos"}`}
        </span>
        <span className="flex gap-1">
          {activos > 0 && (
            <button onClick={() => onChange(FILTRO_INICIAL)} className="min-h-7 rounded-md px-2 font-medium text-accent hover:bg-accent-soft">
              Limpiar filtros
            </button>
          )}
          {onExport && (
            <button
              onClick={onExport}
              disabled={total === 0}
              className="min-h-7 rounded-md px-2 font-medium text-accent hover:bg-accent-soft disabled:cursor-not-allowed disabled:opacity-50"
            >
              Exportar CSV
            </button>
          )}
        </span>
      </div>
    </div>
  );
}
