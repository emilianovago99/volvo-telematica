// Validación en tiempo de ejecución de lo que llega del servidor (/ws/live y /api).
// No se confía ciegamente en el JSON: un mensaje con forma inesperada se descarta en lugar de
// romper la interfaz. Espejo de backend-api/app/contracts.py; sin dependencias externas a propósito.
import type { AlertEvent, EmpresaPerfil, EstiloBus, EstiloLib, EstilosDatos, VersionEstilo, LiveEnvelope, SecurityEvent, Sensores, Severidad, TelemetryEvent, Vehiculo, VidaUtil } from "../types/telemetry";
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
  const vehiculo = parseVehiculo(v.vehiculo);
  return { bus_id: v.bus_id, seq: v.seq, timestamp: v.timestamp, received_at: v.received_at, sensores, ...(vehiculo ? { vehiculo } : {}) };
}

const NUM_VEHICULO = ["velocidad_kmh", "motor_rpm", "odometro_km", "motor_horas", "temp_exterior_c"] as const;

/** Bloque del FMS: solo campos conocidos y con su tipo; si no queda ninguno, undefined. */
export function parseVehiculo(v: unknown): Vehiculo | undefined {
  if (!isObj(v)) return undefined;
  const out: Vehiculo = {};
  for (const k of NUM_VEHICULO) if (isNum(v[k])) out[k] = v[k] as number;
  if (typeof v.puertas_abiertas === "boolean") out.puertas_abiertas = v.puertas_abiertas;
  return Object.keys(out).length ? out : undefined;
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

const isHex = (v: unknown): v is string => isStr(v) && /^#[0-9a-f]{6}$/i.test(v);
/** Igual que ARTE_MAX_CHARS en backend-api/app/contracts.py (PNG ≤ 400 KB en base64). */
export const ARTE_MAX_CHARS = 22 + Math.floor((400_000 * 4) / 3) + 4;

export function parseEstiloBus(v: unknown): EstiloBus | null {
  if (!isObj(v)) return null;
  const colores = ["alta", "baja", "linea", "trim", "aire", "letrero", "rotulacion"] as const;
  if (!colores.every((c) => isHex(v[c]))) return null;
  if (v.base !== "tec-laguna" && v.base !== "omnibus" && v.base !== "generica") return null;
  if (v.linea_altura !== "media" && v.linea_altura !== "alta") return null;
  const franjas = Array.isArray(v.franjas) ? v.franjas.filter(isHex).slice(0, 3) : [];
  return {
    base: v.base,
    alta: v.alta as string,
    baja: v.baja as string,
    linea: v.linea as string,
    linea_altura: v.linea_altura,
    franjas,
    trim: v.trim as string,
    aire: v.aire as string,
    letrero: v.letrero as string,
    rotulacion: v.rotulacion as string,
    escudo: v.escudo === true,
    // Solo PNG en data URL y acotado (el servidor ya lo validó; aquí no se confía ciegamente).
    arte: isStr(v.arte) && v.arte.startsWith("data:image/png;base64,") && v.arte.length <= ARTE_MAX_CHARS ? v.arte : null,
  };
}

const isId = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;

export function parseEstiloLib(v: unknown): EstiloLib | null {
  if (!isObj(v) || !isId(v.id) || !isStr(v.nombre)) return null;
  const estilo = parseEstiloBus(v.estilo);
  if (!estilo) return null;
  return {
    id: v.id,
    nombre: v.nombre,
    empresa_id: optNullStr(v.empresa_id),
    estilo,
    en_uso: Array.isArray(v.en_uso) ? v.en_uso.filter(isStr) : [],
    gestionable: v.gestionable === true,
    creado_por: optNullStr(v.creado_por) ?? "",
    actualizado_por: optNullStr(v.actualizado_por) ?? "",
    actualizado_en: optNullStr(v.actualizado_en),
  };
}

export function parseEstilosDatos(v: unknown): EstilosDatos | null {
  if (!isObj(v) || !isObj(v.asignaciones)) return null;
  const asig = (m: unknown): Record<string, number | null> =>
    Object.fromEntries(
      Object.entries(isObj(m) ? m : {}).filter(([, x]) => x === null || isId(x)) as [string, number | null][],
    );
  return {
    biblioteca: parseList(v.biblioteca, parseEstiloLib),
    asignaciones: { empresas: asig(v.asignaciones.empresas), buses: asig(v.asignaciones.buses) },
  };
}

export function parseVersionEstilo(v: unknown): VersionEstilo | null {
  if (!isObj(v) || !isId(v.id) || !isStr(v.accion) || !isStr(v.nombre)) return null;
  const acciones = ["crear", "editar", "renombrar", "eliminar", "restaurar"] as const;
  if (!acciones.includes(v.accion as (typeof acciones)[number])) return null;
  const r = isObj(v.resumen) ? v.resumen : {};
  return {
    id: v.id,
    accion: v.accion as VersionEstilo["accion"],
    cambiado_en: optNullStr(v.cambiado_en),
    cambiado_por: optNullStr(v.cambiado_por) ?? "",
    nombre: v.nombre,
    resumen: {
      alta: isHex(r.alta) ? r.alta : undefined,
      baja: isHex(r.baja) ? r.baja : undefined,
      linea: isHex(r.linea) ? r.linea : undefined,
    },
    tiene_arte: v.tiene_arte === true,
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
  if (msg.type === "estilos") {
    const d = isObj(msg.data) ? msg.data : {};
    const empresas = Array.isArray(d.empresas) ? d.empresas.filter(isStr) : null;
    return { type: "estilos", data: { empresas } };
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

const UNIDADES_VIDA: readonly VidaUtil["unidad"][] = ["horas", "lecturas", "ciclos"];
const ESTADOS_VIDA: readonly VidaUtil["estado"][] = ["verde", "ambar", "rojo"];
const numONull = (v: unknown) => (v === null || v === undefined ? null : isNum(v) ? v : undefined);

/** Fila de GET /api/vida-util. */
export function parseVidaUtil(v: unknown): VidaUtil | null {
  if (!isObj(v) || !isNum(v.id) || !isStr(v.bus_id) || !isStr(v.sensor) || !isStr(v.nombre) || !isStr(v.modelo)) return null;
  if (!UNIDADES_VIDA.includes(v.unidad as VidaUtil["unidad"]) || !ESTADOS_VIDA.includes(v.estado as VidaUtil["estado"])) return null;
  if (!isNum(v.vida_nominal) || !isNum(v.uso) || !isNum(v.pct) || !isFecha(v.instalado_en)) return null;
  const ritmo = numONull(v.ritmo_dia);
  const dias = numONull(v.dias_restantes);
  if (ritmo === undefined || dias === undefined) return null;
  const fecha = isStr(v.fecha_estimada) && /^\d{4}-\d{2}-\d{2}$/.test(v.fecha_estimada) ? v.fecha_estimada : null;
  return {
    id: v.id, bus_id: v.bus_id, sensor: v.sensor, nombre: v.nombre, modelo: v.modelo,
    unidad: v.unidad as VidaUtil["unidad"], vida_nominal: v.vida_nominal, uso: v.uso, pct: v.pct,
    estado: v.estado as VidaUtil["estado"], ritmo_dia: ritmo, dias_restantes: dias, fecha_estimada: fecha,
    instalado_en: v.instalado_en,
  };
}
