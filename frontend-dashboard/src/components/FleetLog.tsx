import { useState } from "react";
import { formatHora, formatRelativo } from "../lib/format";
import { SEVERIDAD_LABEL } from "../lib/sensors";
import type { AlertEvent, Severidad } from "../types/telemetry";
import { SeverityIcon } from "./AlertList";
import { IconShield } from "./icons";
import { Label } from "./Section";

const MAX_ROWS = 50;
const FILTROS: { id: Severidad | "todas"; label: string }[] = [
  { id: "todas", label: "Todas" },
  { id: "critica", label: SEVERIDAD_LABEL.critica },
  { id: "advertencia", label: SEVERIDAD_LABEL.advertencia },
  { id: "info", label: SEVERIDAD_LABEL.info },
];

/**
 * Bitácora general (solo técnico): alertas de todas las unidades de todas las empresas, más recientes
 * primero. Cada unidad es un enlace que abre su detalle arriba.
 */
export function FleetLog({
  alerts,
  empresaDe,
  onOpen,
  now,
}: {
  alerts: AlertEvent[];
  empresaDe: (busId: string) => string;
  onOpen: (busId: string) => void;
  now: number;
}) {
  const [filtro, setFiltro] = useState<Severidad | "todas">("todas");
  const rows = (filtro === "todas" ? alerts : alerts.filter((a) => a.severidad === filtro)).slice(0, MAX_ROWS);

  return (
    <div>
      <div role="group" aria-label="Filtrar por severidad" className="mb-4 inline-flex flex-wrap gap-1 rounded-lg bg-canvas p-1">
        {FILTROS.map((f) => (
          <button
            key={f.id}
            aria-pressed={filtro === f.id}
            onClick={() => setFiltro(f.id)}
            className={`min-h-8 rounded-md px-3 text-sm font-medium transition-colors duration-200 ${
              filtro === f.id ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {rows.length === 0 ? (
        <p className="flex items-center gap-2 py-4 text-sm text-muted">
          <IconShield className="text-ok" />
          {alerts.length === 0 ? "Sin alertas en ninguna unidad durante la sesión." : "Sin alertas con esta severidad."}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead>
              <tr>
                <th className="pb-3 pr-4 font-normal"><Label>Alerta</Label></th>
                <th className="pb-3 pr-4 font-normal"><Label>Empresa</Label></th>
                <th className="pb-3 pr-4 font-normal"><Label>Unidad</Label></th>
                <th className="pb-3 pr-4 font-normal"><Label>Código</Label></th>
                <th className="pb-3 font-normal"><Label>Hora</Label></th>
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
                        {a.valor !== null && <span className="tabular block text-xs text-muted">Valor {a.valor}</span>}
                      </span>
                    </span>
                  </td>
                  <td className="py-3 pr-4 text-muted">{empresaDe(a.bus_id)}</td>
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
      )}
    </div>
  );
}
