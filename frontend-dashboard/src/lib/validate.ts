// Validación en tiempo de ejecución de lo que llega del servidor (/ws/live y /api).
// No se confía ciegamente en el JSON: un mensaje con forma inesperada se descarta en lugar de
// romper la interfaz. Espejo de backend-api/app/contracts.py; sin dependencias externas a propósito.
import type { AlertEvent, EmpresaPerfil, LiveEnvelope, SecurityEvent, Sensores, Severidad, TelemetryEvent } from "../types/telemetry";
import { SENSORS } from "./sensors";

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isFecha = (v: unknown): v is string => isStr(v) && !Number.isNaN(Date.parse(v));
const optStr = (v: unknown) => v === undefined || v === null || isStr(v);
const SEVERIDADES: readonly Severidad[] = ["info", "advertencia", "critica"];
const isSeveridad = (v: unknown): v is Severidad => SEVERIDADES.includes(v as Severidad);

/** Solo claves del catálogo, con el tipo que corresponde; descarta lo demás. */
export function parseSensores(v: unknown): Sensores | null {
  if (!isObj(v)) return null;
  const out: Record<string, number | boolean> = {};
  for (const m of SENSORS) {
    const x = v[m.key];
    if (x === undefined || x === null) continue;
    if (m.tipo === "booleano" ? typeof x !== "boolean" : !isNum(x)) return null;
    out[m.key] = x as number | boolean;
  }
  return out as Sensores;
}

export function parseTelemetry(v: unknown): TelemetryEvent | null {
  if (!isObj(v) || !isStr(v.bus_id) || !isNum(v.seq) || !isFecha(v.timestamp) || !isFecha(v.received_at)) return null;
  const sensores = parseSensores(v.sensores);
  if (!sensores) return null;
  return { bus_id: v.bus_id, seq: v.seq, timestamp: v.timestamp, received_at: v.received_at, sensores };
}

export function parseAlert(v: unknown): AlertEvent | null {
  if (
    !isObj(v) || !isStr(v.bus_id) || !isNum(v.seq) || !isStr(v.tipo) || !isSeveridad(v.severidad) ||
    !isStr(v.mensaje) || !isFecha(v.creada_en) || !(v.valor === undefined || v.valor === null || isNum(v.valor))
  ) {
    return null;
  }
  return {
    bus_id: v.bus_id, seq: v.seq, tipo: v.tipo, severidad: v.severidad, mensaje: v.mensaje,
    valor: v.valor as number | null | undefined, creada_en: v.creada_en,
  };
}

export function parseSecurityEvent(v: unknown): SecurityEvent | null {
  if (!isObj(v) || !isStr(v.tipo) || !isSeveridad(v.severidad) || !isFecha(v.ocurrido_en)) return null;
  if (!optStr(v.bus_id) || !optStr(v.topico)) return null;
  return {
    tipo: v.tipo,
    severidad: v.severidad,
    bus_id: (v.bus_id as string | null | undefined) ?? null,
    topico: (v.topico as string | null | undefined) ?? null,
    ocurrido_en: v.ocurrido_en,
    detalle: isObj(v.detalle) ? v.detalle : {},
  };
}

const optNullStr = (v: unknown) => (typeof v === "string" ? v : null);

export function parseEmpresaPerfil(v: unknown): EmpresaPerfil | null {
  if (!isObj(v) || !isStr(v.id)) return null;
  return {
    id: v.id,
    nombre: optNullStr(v.nombre),
    abrev: optNullStr(v.abrev),
    color: optNullStr(v.color),
    actualizado_en: optNullStr(v.actualizado_en),
    actualizado_por: optNullStr(v.actualizado_por),
  };
}

export function parseEnvelope(raw: unknown): LiveEnvelope | null {
  if (typeof raw !== "string") return null;
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObj(msg)) return null;
  if (msg.type === "telemetry") {
    const data = parseTelemetry(msg.data);
    return data && { type: "telemetry", data };
  }
  if (msg.type === "alert") {
    const data = parseAlert(msg.data);
    return data && { type: "alert", data };
  }
  if (msg.type === "empresa") {
    const data = parseEmpresaPerfil(msg.data);
    return data && { type: "empresa", data };
  }
  if (msg.type === "security_event") {
    const data = parseSecurityEvent(msg.data);
    return data && { type: "security_event", data };
  }
  return null;
}

/** Lista de la API: se conservan solo los elementos válidos. */
export function parseList<T>(v: unknown, parse: (x: unknown) => T | null): T[] {
  return Array.isArray(v) ? v.map(parse).filter((x): x is T => x !== null) : [];
}
