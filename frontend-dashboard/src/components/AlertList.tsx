import { formatHora, formatRelativo } from "../lib/format";
import { SEVERIDAD_LABEL } from "../lib/sensors";
import type { AlertEvent, Severidad } from "../types/telemetry";
import { IconInfo, IconShield, IconWarning } from "./icons";

export function SeverityIcon({ severidad }: { severidad: Severidad }) {
  const label = SEVERIDAD_LABEL[severidad];
  if (severidad === "info") {
    return <IconInfo className="shrink-0 text-accent" role="img" aria-hidden={false} aria-label={label} />;
  }
  return (
    <IconWarning
      className={`shrink-0 ${severidad === "critica" ? "text-bad" : "text-warn"}`}
      role="img"
      aria-hidden={false}
      aria-label={label}
    />
  );
}

/** Alertas de la unidad, más recientes primero. */
export function AlertList({ alerts, tecnico, now }: { alerts: AlertEvent[]; tecnico: boolean; now: number }) {
  if (alerts.length === 0) {
    return (
      <p className="flex items-center gap-2 py-6 text-sm text-muted">
        <IconShield className="text-ok" /> Sin alertas con estos filtros.
      </p>
    );
  }
  return (
    <ul
      className="-my-1 max-h-[26rem] divide-y divide-line overflow-y-auto overscroll-contain pr-1"
      tabIndex={0}
      aria-label={`${alerts.length} alertas de la unidad`}
    >
      {alerts.slice(0, 200).map((a) => (
        <li key={`${a.bus_id}-${a.seq}-${a.tipo}`} className="flex items-start gap-3 py-3">
          <span className="mt-0.5">
            <SeverityIcon severidad={a.severidad} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-ink">{a.mensaje}</p>
            <p className="tabular mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted">
              {a.valor != null && <span>Valor {a.valor}</span>}
              {tecnico && <code className="rounded bg-canvas px-1.5 py-0.5 font-mono text-xs">{a.tipo}</code>}
            </p>
          </div>
          <time className="shrink-0 text-xs text-muted" dateTime={a.creada_en} title={formatHora(a.creada_en)}>
            {formatRelativo(a.creada_en, now)}
          </time>
        </li>
      ))}
    </ul>
  );
}
