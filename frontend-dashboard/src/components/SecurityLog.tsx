import { formatHora, securityLabel } from "../lib/format";
import type { SecurityEvent } from "../types/telemetry";
import { SeverityIcon } from "./AlertList";
import { IconShield } from "./icons";
import { Label } from "./Section";

/**
 * `bloqueados`: total del periodo según el servidor (la lista `events` está acotada). Si no se conoce
 * (modo demo), se usa el número de eventos de la sesión.
 */
export function SecurityLog({ events, aceptados, bloqueados = events.length }: {
  events: SecurityEvent[];
  aceptados: number;
  bloqueados?: number;
}) {
  const total = aceptados + bloqueados;
  return (
    <div>
      <dl className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Stat label="Aceptados" value={aceptados} />
        <Stat label="Bloqueados" value={bloqueados} tone={bloqueados ? "bad" : undefined} />
        <Stat label="Tasa de rechazo" className="col-span-2 sm:col-span-1" value={total ? `${((bloqueados / total) * 100).toFixed(1)} %` : "—"} />
      </dl>

      {events.length === 0 ? (
        <p className="flex items-center gap-2 py-4 text-sm text-muted">
          <IconShield className="text-ok" /> No se han detectado mensajes rechazados.
        </p>
      ) : (
        <div
          className="-mx-1 max-h-[28rem] overflow-auto overscroll-contain px-1"
          tabIndex={0}
          role="region"
          aria-label={`Bitácora de ciberseguridad: ${events.length} eventos`}
        >
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead>
              <tr>
                <th className="sticky top-0 z-10 bg-surface pb-3 pr-4 font-normal"><Label>Evento</Label></th>
                <th className="sticky top-0 z-10 bg-surface pb-3 pr-4 font-normal"><Label>Código</Label></th>
                <th className="sticky top-0 z-10 bg-surface pb-3 pr-4 font-normal"><Label>Vehículo</Label></th>
                <th className="sticky top-0 z-10 bg-surface pb-3 pr-4 font-normal"><Label>Hora</Label></th>
                <th className="sticky top-0 z-10 bg-surface pb-3 font-normal"><Label>Detalle</Label></th>
              </tr>
            </thead>
            <tbody>
              {events.slice(0, 300).map((e, i) => (
                <tr key={`${e.ocurrido_en}-${i}`} className="border-t border-line align-top">
                  <td className="py-3.5 pr-4">
                    <span className="flex items-center gap-3">
                      <SeverityIcon severidad={e.severidad} />
                      {securityLabel(e.tipo)}
                    </span>
                  </td>
                  <td className="py-3.5 pr-4 font-mono text-xs text-muted">{e.tipo}</td>
                  <td className="tabular py-3.5 pr-4 text-muted">{e.bus_id ?? "—"}</td>
                  <td className="tabular py-3.5 pr-4 text-muted">{formatHora(e.ocurrido_en)}</td>
                  <td className="py-3.5">
                    <details>
                      <summary className="inline-flex min-h-6 select-none items-center text-sm text-accent hover:underline">Ver</summary>
                      <pre className="mt-2 max-w-xs overflow-x-auto rounded-sm bg-canvas p-2 font-mono text-xs text-muted">
                        {JSON.stringify({ topico: e.topico, ...e.detalle }, null, 2)}
                      </pre>
                    </details>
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

function Stat({ label, value, tone, className = "" }: { label: string; value: number | string; tone?: "bad"; className?: string }) {
  return (
    <div className={`rounded-lg bg-canvas px-4 py-3 ${className}`}>
      <dt><Label>{label}</Label></dt>
      <dd className={`tabular mt-1 text-2xl font-semibold tracking-tight ${tone === "bad" ? "text-bad" : "text-ink"}`}>{value}</dd>
    </div>
  );
}
