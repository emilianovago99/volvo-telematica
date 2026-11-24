import { useEffect, useState } from "react";
import { SENSORS, type SensorKey } from "../lib/sensors";
import type { TelemetryEvent } from "../types/telemetry";

export interface Agregado {
  avg: number;
  min: number | null;
  max: number | null;
}
export interface PuntoResumen {
  t: string;
  /** Lecturas recibidas en el intervalo. */
  n: number;
  sensores: Partial<Record<SensorKey, Agregado>>;
}
export interface Resumen {
  desde: string;
  hasta: string;
  bucket_s: number;
  puntos: PuntoResumen[];
}

export const HORAS = [1, 6, 24, 72, 168] as const;
export type Horas = (typeof HORAS)[number];
export const HORAS_LABEL: Record<Horas, string> = { 1: "1 h", 6: "6 h", 24: "24 h", 72: "3 días", 168: "7 días" };
export const esHoras = (v: unknown): v is Horas => HORAS.includes(Number(v) as Horas);
/** Igual que backend-api/app/api/routes.py (BUCKETS). */
const BUCKET_S: Record<Horas, number> = { 1: 60, 6: 300, 24: 900, 72: 1800, 168: 3600 };

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

function parseResumen(v: unknown): Resumen | null {
  if (typeof v !== "object" || v === null) return null;
  const r = v as Record<string, unknown>;
  if (typeof r.desde !== "string" || typeof r.hasta !== "string" || !num(r.bucket_s) || !Array.isArray(r.puntos)) return null;
  const puntos: PuntoResumen[] = [];
  for (const p of r.puntos) {
    if (typeof p !== "object" || p === null || typeof p.t !== "string" || num(p.n) === null) continue;
    const sensores: PuntoResumen["sensores"] = {};
    for (const m of SENSORS) {
      const a = p.sensores?.[m.key];
      if (a && num(a.avg) !== null) sensores[m.key] = { avg: a.avg, min: num(a.min), max: num(a.max) };
    }
    puntos.push({ t: p.t, n: p.n, sensores });
  }
  return { desde: r.desde, hasta: r.hasta, bucket_s: r.bucket_s as number, puntos };
}

/** Mismo agregado que el backend, calculado en el navegador (modo demo sin backend). */
export function agregarLocal(history: TelemetryEvent[], horas: Horas, now = Date.now()): Resumen {
  const bucket = BUCKET_S[horas] * 1000;
  const desde = now - horas * 3_600_000;
  const grupos = new Map<number, TelemetryEvent[]>();
  for (const t of history) {
    const ts = Date.parse(t.received_at);
    if (ts < desde) continue;
    const b = Math.floor(ts / bucket) * bucket;
    grupos.set(b, [...(grupos.get(b) ?? []), t]);
  }
  const puntos = [...grupos.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([b, ts]) => {
      const sensores: PuntoResumen["sensores"] = {};
      for (const m of SENSORS) {
        const vs = ts.map((t) => t.sensores[m.key]).filter((v) => v !== undefined && v !== null).map(Number);
        if (vs.length === 0) continue;
        const avg = vs.reduce((s, v) => s + v, 0) / vs.length;
        sensores[m.key] =
          m.tipo === "booleano" ? { avg, min: null, max: null } : { avg, min: Math.min(...vs), max: Math.max(...vs) };
      }
      return { t: new Date(b).toISOString(), n: ts.length, sensores };
    });
  return { desde: new Date(desde).toISOString(), hasta: new Date(now).toISOString(), bucket_s: BUCKET_S[horas], puntos };
}

// Caché breve compartida: varios widgets piden el mismo resumen (histórico, estadísticas, conectividad).
const cache = new Map<string, { at: number; data: Promise<Resumen | null> }>();
const TTL_MS = 30_000;

function pedir(bus: string, horas: Horas): Promise<Resumen | null> {
  const k = `${bus}|${horas}`;
  const hit = cache.get(k);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.data;
  const data = fetch(`/api/buses/${encodeURIComponent(bus)}/resumen?horas=${horas}`, { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then(parseResumen)
    .catch(() => null);
  cache.set(k, { at: Date.now(), data });
  return data;
}

/**
 * Histórico agregado de una unidad; se refresca cada 60 s. Con `local` (modo demo) se calcula con esas
 * lecturas en lugar de pedirlo al servidor. `error` = el servidor no respondió.
 */
export function useResumen(bus: string | undefined, horas: Horas, local?: TelemetryEvent[]) {
  const [state, setState] = useState<{ data: Resumen | null; cargando: boolean; error: boolean }>({
    data: null,
    cargando: true,
    error: false,
  });

  const usarLocal = local !== undefined;
  const localData = usarLocal && bus ? agregarLocal(local, horas) : null;

  useEffect(() => {
    if (!bus || usarLocal) return;
    let activo = true;
    // Otra unidad u otro periodo: no mostrar los datos anteriores mientras llegan los nuevos.
    setState({ data: null, cargando: true, error: false });
    const cargar = () =>
      void pedir(bus, horas).then((data) => {
        if (activo) setState({ data, cargando: false, error: data === null });
      });
    cargar();
    const timer = window.setInterval(cargar, 60_000);
    return () => {
      activo = false;
      window.clearInterval(timer);
    };
  }, [bus, horas, usarLocal]);

  return usarLocal ? { data: localData, cargando: false, error: false } : state;
}
