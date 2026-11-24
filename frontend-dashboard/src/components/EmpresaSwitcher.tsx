import { IconWarning } from "./icons";

export interface EmpresaItem {
  id: string;
  nombre: string;
  unidades: number;
  atencion: number; // unidades con algún sensor en atención
  sinDatos: number; // unidades sin lecturas o con lecturas viejas
  alertas: number;
}

/** Capa de empresas (solo técnico): resumen de la flota de cada una; al elegirla se abren sus unidades. */
export function EmpresaSwitcher({ empresas, onSelect }: { empresas: EmpresaItem[]; onSelect: (id: string) => void }) {
  return (
    <div role="group" aria-label="Empresas" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {empresas.map((e) => {
        return (
          <button
            key={e.id}
            onClick={() => onSelect(e.id)}
            className="group rounded-xl border border-line bg-surface p-4 text-left transition-colors duration-200 hover:border-accent"
          >
            <span className="flex items-baseline justify-between gap-2">
              <span className="truncate text-[15px] font-semibold text-ink">{e.nombre}</span>
              <span className="tabular flex shrink-0 items-center gap-1 text-xs text-muted">
                {e.unidades} {e.unidades === 1 ? "unidad" : "unidades"}
                <span aria-hidden className="text-sm transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-accent">
                  →
                </span>
              </span>
            </span>
            <span className="tabular mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
              {e.atencion > 0 ? (
                <span className="inline-flex items-center gap-1 font-medium text-warn">
                  <IconWarning width={12} height={12} />
                  {e.atencion} en atención
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-ok">
                  <span className="size-1.5 rounded-full bg-ok" aria-hidden />
                  Sin pendientes
                </span>
              )}
              {e.sinDatos > 0 && <span className="text-muted">{e.sinDatos} sin datos recientes</span>}
              {e.alertas > 0 && (
                <span className="text-muted">
                  {e.alertas} {e.alertas === 1 ? "alerta" : "alertas"}
                </span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}
