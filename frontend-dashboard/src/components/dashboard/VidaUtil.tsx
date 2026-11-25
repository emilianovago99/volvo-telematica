// Vida útil de los sensores (vista Posventa): semáforo por sensor y cuándo conviene cambiarlo.
// Umbrales del equipo: 0–79 % verde, 80–89 % ámbar (aviso preventivo), 90 %+ rojo (cambio prioritario).
import { useState } from "react";
import type { EmpresaVista } from "../../lib/empresas";
import type { EstadoVida, VidaUtil } from "../../types/telemetry";
import { EmpresaTag } from "../EmpresaSwitcher";

const num = new Intl.NumberFormat("es-MX", { maximumFractionDigits: 0 });
const fechaCorta = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export const ESTADO_VIDA: Record<EstadoVida, { label: string; accion: string; barra: string; pill: string }> = {
  verde: { label: "Normal", accion: "Operación normal", barra: "bg-ok", pill: "bg-ok-soft text-ok" },
  ambar: { label: "Aviso", accion: "Programar cambio en el próximo servicio", barra: "bg-warn", pill: "bg-warn-soft text-warn" },
  rojo: { label: "Cambiar", accion: "Cambio prioritario", barra: "bg-bad", pill: "bg-bad-soft text-bad" },
};

function cuando(v: VidaUtil): string {
  if (v.dias_restantes === 0) return "Vida útil agotada";
  if (v.dias_restantes === null || !v.fecha_estimada) return "Sin ritmo de uso todavía";
  const dias = v.dias_restantes;
  const plazo = dias < 1 ? "menos de 1 día" : dias < 60 ? `~${num.format(dias)} días` : dias < 730 ? `~${num.format(dias / 30.4)} meses` : `~${num.format(dias / 365)} años`;
  return `100 % en ${plazo} · ${fechaCorta.format(new Date(v.fecha_estimada))}`;
}

/** Barra 0–100 % con las marcas de 80 % y 90 %. */
export function BarraVida({ v }: { v: VidaUtil }) {
  const e = ESTADO_VIDA[v.estado];
  return (
    <div
      className="relative h-2.5 w-full overflow-hidden rounded-full bg-chrome"
      role="meter"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.min(v.pct, 100)}
      aria-label={`${v.nombre}: ${v.pct} % de su vida útil`}
    >
      <div className={`h-full rounded-full ${e.barra}`} style={{ width: `${Math.min(v.pct, 100)}%` }} />
      <span aria-hidden className="absolute inset-y-0 left-[80%] w-px bg-surface" />
      <span aria-hidden className="absolute inset-y-0 left-[90%] w-px bg-surface" />
    </div>
  );
}

function Pill({ estado }: { estado: EstadoVida }) {
  const e = ESTADO_VIDA[estado];
  return <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${e.pill}`}>{e.label}</span>;
}

/** Botón de dos pasos (el visor no admite confirm()): "Registrar cambio" → "¿Confirmar?". */
function RegistrarCambio({ v, onReemplazo }: { v: VidaUtil; onReemplazo: (bus: string, sensor: string) => Promise<void> }) {
  const [paso, setPaso] = useState<"inicio" | "confirmar" | "enviando">("inicio");
  const [error, setError] = useState<string>();
  if (paso === "inicio") {
    return (
      <button
        type="button"
        onClick={() => {
          setError(undefined);
          setPaso("confirmar");
        }}
        className="rounded-md border border-line px-2 py-1 text-xs font-medium text-ink hover:bg-canvas"
      >
        Registrar cambio
      </button>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-1.5 text-xs">
      <span className="text-muted">¿Se cambió el {v.modelo}?</span>
      <button
        type="button"
        disabled={paso === "enviando"}
        onClick={async () => {
          setPaso("enviando");
          try {
            await onReemplazo(v.bus_id, v.sensor);
            setPaso("inicio");
          } catch (e) {
            setError(e instanceof Error ? e.message : "No se pudo registrar");
            setPaso("confirmar");
          }
        }}
        className="rounded-md bg-accent px-2 py-1 font-medium text-white disabled:opacity-60"
      >
        {paso === "enviando" ? "Registrando…" : "Sí, contador a 0"}
      </button>
      <button type="button" onClick={() => setPaso("inicio")} className="rounded-md px-2 py-1 text-muted hover:bg-canvas">
        Cancelar
      </button>
      {error && <span className="basis-full text-bad">{error}</span>}
    </span>
  );
}

function Resumen({ datos }: { datos: VidaUtil[] }) {
  const n = (e: EstadoVida) => datos.filter((v) => v.estado === e).length;
  return (
    <div className="flex flex-wrap gap-2 text-sm">
      {(["rojo", "ambar", "verde"] as const).map((e) => (
        <span key={e} className={`inline-flex items-center gap-2 rounded-lg px-3 py-1.5 ${ESTADO_VIDA[e].pill}`}>
          <span className="tabular text-base font-semibold">{n(e)}</span>
          {ESTADO_VIDA[e].accion.toLowerCase()}
        </span>
      ))}
    </div>
  );
}

/** Panel de flota: todos los sensores ordenados del más gastado al menos gastado. */
export function VidaUtilFlota({
  datos,
  cargando,
  error,
  empresaDe,
  onOpen,
  onReemplazo,
}: {
  datos: VidaUtil[];
  cargando: boolean;
  error?: string;
  empresaDe: (bus: string) => EmpresaVista | undefined;
  onOpen: (bus: string) => void;
  onReemplazo?: (bus: string, sensor: string) => Promise<void>;
}) {
  if (error) return <p className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">{error}</p>;
  if (cargando && datos.length === 0) return <p className="text-sm text-muted">Cargando vida útil…</p>;
  if (datos.length === 0) return <p className="text-sm text-muted">Ninguna unidad tiene sensores registrados.</p>;
  const orden = [...datos].sort((a, b) => b.pct - a.pct);
  return (
    <div className="flex flex-col gap-4">
      <Resumen datos={datos} />
      <ul className="max-h-[32rem] divide-y divide-line overflow-y-auto overscroll-contain">
        {orden.map((v) => {
          const empresa = empresaDe(v.bus_id);
          return (
            <li key={v.id} className="grid gap-x-4 gap-y-1.5 py-3 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_auto] sm:items-center">
              <div className="min-w-0">
                <button type="button" onClick={() => onOpen(v.bus_id)} className="flex items-center gap-1.5 text-sm font-medium text-accent hover:underline">
                  {empresa && <EmpresaTag empresa={empresa} size="sm" />}
                  <span className="tabular">{v.bus_id}</span>
                </button>
                <p className="truncate text-sm text-ink">
                  {v.nombre} <span className="text-muted">· {v.modelo}</span>
                </p>
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-3">
                  <BarraVida v={v} />
                  <span className="tabular w-14 shrink-0 text-right text-sm font-semibold text-ink">{v.pct.toFixed(1)} %</span>
                </div>
                <p className="mt-1 text-xs text-muted">
                  <span className="tabular">{num.format(v.uso)} / {num.format(v.vida_nominal)} {v.unidad}</span> · {cuando(v)}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                <Pill estado={v.estado} />
                {onReemplazo && v.estado !== "verde" && <RegistrarCambio v={v} onReemplazo={onReemplazo} />}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Panel de una unidad: el desgaste de cada uno de sus sensores. */
export function DesgasteUnidad({
  datos,
  cargando,
  error,
  onReemplazo,
}: {
  datos: VidaUtil[];
  cargando: boolean;
  error?: string;
  onReemplazo?: (bus: string, sensor: string) => Promise<void>;
}) {
  if (error) return <p className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">{error}</p>;
  if (cargando && datos.length === 0) return <p className="text-sm text-muted">Cargando vida útil…</p>;
  if (datos.length === 0) return <p className="text-sm text-muted">Esta unidad no tiene sensores registrados.</p>;
  return (
    <ul className="flex flex-col gap-4">
      {datos.map((v) => (
        <li key={v.id} className="flex flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-2">
            <p className="min-w-0 truncate text-sm font-medium text-ink">
              {v.nombre} <span className="font-normal text-muted">· {v.modelo}</span>
            </p>
            <span className="tabular shrink-0 text-sm font-semibold text-ink">{v.pct.toFixed(1)} %</span>
          </div>
          <BarraVida v={v} />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted">{cuando(v)}</p>
            <span className="flex items-center gap-2">
              <Pill estado={v.estado} />
              {onReemplazo && v.estado !== "verde" && <RegistrarCambio v={v} onReemplazo={onReemplazo} />}
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}
