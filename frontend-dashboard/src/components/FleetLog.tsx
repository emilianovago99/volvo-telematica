import type { EmpresaVista } from "../lib/empresas";
import { formatHora, formatRelativo } from "../lib/format";
import { EmpresaTag } from "./EmpresaSwitcher";
import type { AlertEvent } from "../types/telemetry";
import { SeverityIcon } from "./AlertList";
import { IconShield } from "./icons";
import { Label } from "./Section";

const MAX_ROWS = 300;

/**
 * Bitácora de alertas (ya filtradas por AlertFilters), más recientes primero. Cada unidad es un enlace
 * que abre su detalle.
 */
export function FleetLog({
  alerts,
  empresaDe,
  onOpen,
  now,
}: {
  alerts: AlertEvent[];
  empresaDe: (busId: string) => EmpresaVista | undefined;
  onOpen: (busId: string) => void;
  now: number;
}) {
  const rows = alerts.slice(0, MAX_ROWS);

  return (
    <div>
      {rows.length === 0 ? (
        <p className="flex items-center gap-2 py-4 text-sm text-muted">
          <IconShield className="text-ok" />
          Sin alertas con estos filtros.
        </p>
      ) : (
        <>
        {/* Móvil: tarjetas (una tabla de 5 columnas no cabe en 390 px). El código técnico queda en escritorio. */}
        <ul
          className="-mx-1 max-h-[32rem] divide-y divide-line overflow-y-auto overscroll-contain px-1 sm:hidden"
          aria-label={`Bitácora: ${rows.length} alertas`}
        >
          {rows.map((a) => {
            const e = empresaDe(a.bus_id);
            return (
              <li key={`m-${a.bus_id}-${a.seq}-${a.tipo}`} className="flex items-start gap-3 py-3">
                <span className="mt-0.5">
                  <SeverityIcon severidad={a.severidad} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-ink">{a.mensaje}</p>
                  {a.valor != null && <p className="tabular text-xs text-muted">Valor {a.valor}</p>}
                  <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                    {e && <EmpresaTag empresa={e} size="sm" />}
                    <button
                      onClick={() => onOpen(a.bus_id)}
                      className="tabular -mx-1 min-h-8 rounded px-1 text-sm text-accent hover:underline"
                      aria-label={`Ver unidad ${a.bus_id}`}
                    >
                      {a.bus_id}
                    </button>
                    <time className="tabular" dateTime={a.creada_en} title={formatHora(a.creada_en)}>
                      {formatRelativo(a.creada_en, now)}
                    </time>
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
        <div
          className="-mx-1 hidden max-h-[32rem] overflow-auto overscroll-contain px-1 sm:block"
          tabIndex={0}
          role="region"
          aria-label={`Bitácora: ${rows.length} alertas`}
        >
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead>
              <tr>
                <th className="sticky top-0 z-10 bg-surface pb-3 pr-4 font-normal"><Label>Alerta</Label></th>
                <th className="sticky top-0 z-10 bg-surface pb-3 pr-4 font-normal"><Label>Empresa</Label></th>
                <th className="sticky top-0 z-10 bg-surface pb-3 pr-4 font-normal"><Label>Unidad</Label></th>
                <th className="sticky top-0 z-10 bg-surface pb-3 pr-4 font-normal"><Label>Código</Label></th>
                <th className="sticky top-0 z-10 bg-surface pb-3 font-normal"><Label>Hora</Label></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr key={`${a.bus_id}-${a.seq}-${a.tipo}`} className="border-t border-line align-top">
                  <td className="py-3 pr-4">
                    <span className="flex items-start gap-3">
                      <span className="mt-0.5">
                        <SeverityIcon severidad={a.severidad} />
                      </span>
                      <span>
                        <span className="font-medium text-ink">{a.mensaje}</span>
                        {a.valor != null && <span className="tabular block text-xs text-muted">Valor {a.valor}</span>}
                      </span>
                    </span>
                  </td>
                  <td className="py-3 pr-4 text-muted">
                    {(() => {
                      const e = empresaDe(a.bus_id);
                      return e ? (
                        <span className="flex items-center gap-2">
                          <EmpresaTag empresa={e} size="sm" />
                          <span className="truncate">{e.nombre}</span>
                        </span>
                      ) : (
                        "—"
                      );
                    })()}
                  </td>
                  <td className="py-3 pr-4">
                    <button
                      onClick={() => onOpen(a.bus_id)}
                      className="tabular -mx-1 min-h-8 rounded px-1 text-accent hover:underline"
                      aria-label={`Ver unidad ${a.bus_id}`}
                    >
                      {a.bus_id}
                    </button>
                  </td>
                  <td className="py-3 pr-4">
                    <code className="rounded bg-canvas px-1.5 py-0.5 font-mono text-xs text-muted">{a.tipo}</code>
                  </td>
                  <td className="tabular py-3 text-muted">
                    <time dateTime={a.creada_en} title={formatRelativo(a.creada_en, now)}>
                      {formatHora(a.creada_en)}
                    </time>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}
    </div>
  );
}
