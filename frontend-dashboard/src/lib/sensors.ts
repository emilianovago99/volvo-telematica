// Catálogo de sensores de carrocería (docs/sensores-configurables.md).
// Espejo de shared/contracts/telemetry.schema.json; umbrales espejo de backend-api/app/alerts/rules.py
// (Thresholds): mantener sincronizados. Añadir un sensor = una entrada en SENSORS (+ ícono y 3D opcionales).
import type { Sensores, Severidad, TelemetryEvent } from "../types/telemetry";

export const THRESHOLDS = {
  ac_temp_max_c: 28,
  ac_temp_min_c: 16,
  wc_nivel_min_pct: 15,
  wc_puerta_abierta_max_s: 600,
  luz_min_lux: 50,
  cabina_temp_min_c: 16,
  cabina_temp_max_c: 30,
  cabina_humedad_min_pct: 30,
  cabina_humedad_max_pct: 70,
  cabina_co2_max_ppm: 1200,
  wc_agua_min_pct: 15,
} as const;

export type SensorKey = keyof Sensores;
export type Estado = "normal" | "atencion";
export type Zona = "clima" | "sanitario" | "iluminacion" | "cabina" | "seguridad";

interface Base {
  key: SensorKey;
  label: string;
  zona: Zona;
  /** Texto del rango aceptable para la UI. */
  rango: string;
  /** true si la unidad del prototipo lo envía hoy. */
  prototipo?: boolean;
}
export interface SensorNumerico extends Base {
  tipo: "numero";
  unit: string;
  decimales: number;
  /** Líneas de umbral a dibujar en la gráfica de tendencias. */
  limites: number[];
  atencion: (v: number) => boolean;
}
export interface SensorBooleano extends Base {
  tipo: "booleano";
  unit: "";
  textos: { si: string; no: string };
  limites: number[]; // siempre vacío para booleanos
  /** `seg` = segundos que lleva en true (para reglas con duración, como la puerta del WC). */
  atencion: (v: boolean, seg: number) => boolean;
}
export type SensorMeta = SensorNumerico | SensorBooleano;

const T = THRESHOLDS;
const fuera = (v: number, min: number, max: number) => v < min || v > max;

export const SENSORS: SensorMeta[] = [
  // --- Prototipo (los que envía hoy el Arduino UNO Q)
  {
    key: "ac_temp_c", label: "Aire acondicionado", zona: "clima", tipo: "numero", unit: "°C", decimales: 1, prototipo: true,
    rango: `${T.ac_temp_min_c}–${T.ac_temp_max_c} °C`, limites: [T.ac_temp_min_c, T.ac_temp_max_c],
    atencion: (v) => fuera(v, T.ac_temp_min_c, T.ac_temp_max_c),
  },
  {
    key: "wc_nivel_pct", label: "Nivel sanitario", zona: "sanitario", tipo: "numero", unit: "%", decimales: 0, prototipo: true,
    rango: `mín. ${T.wc_nivel_min_pct} %`, limites: [T.wc_nivel_min_pct],
    atencion: (v) => v < T.wc_nivel_min_pct,
  },
  {
    key: "wc_puerta_abierta", label: "Puerta sanitario", zona: "sanitario", tipo: "booleano", unit: "", prototipo: true,
    textos: { si: "Abierta", no: "Cerrada" }, rango: `abierta máx. ${T.wc_puerta_abierta_max_s / 60} min`, limites: [],
    atencion: (_v, seg) => seg > T.wc_puerta_abierta_max_s,
  },
  // --- Resto del catálogo
  {
    key: "luz_interior_lux", label: "Iluminación interior", zona: "iluminacion", tipo: "numero", unit: "lx", decimales: 0,
    rango: `mín. ${T.luz_min_lux} lx`, limites: [T.luz_min_lux],
    atencion: (v) => v < T.luz_min_lux,
  },
  {
    key: "cabina_temp_c", label: "Temperatura cabina", zona: "cabina", tipo: "numero", unit: "°C", decimales: 1,
    rango: `${T.cabina_temp_min_c}–${T.cabina_temp_max_c} °C`, limites: [T.cabina_temp_min_c, T.cabina_temp_max_c],
    atencion: (v) => fuera(v, T.cabina_temp_min_c, T.cabina_temp_max_c),
  },
  {
    key: "cabina_humedad_pct", label: "Humedad cabina", zona: "cabina", tipo: "numero", unit: "%", decimales: 0,
    rango: `${T.cabina_humedad_min_pct}–${T.cabina_humedad_max_pct} %`, limites: [T.cabina_humedad_min_pct, T.cabina_humedad_max_pct],
    atencion: (v) => fuera(v, T.cabina_humedad_min_pct, T.cabina_humedad_max_pct),
  },
  {
    key: "cabina_co2_ppm", label: "CO₂ cabina", zona: "cabina", tipo: "numero", unit: "ppm", decimales: 0,
    rango: `máx. ${T.cabina_co2_max_ppm} ppm`, limites: [T.cabina_co2_max_ppm],
    atencion: (v) => v > T.cabina_co2_max_ppm,
  },
  {
    key: "wc_agua_pct", label: "Agua lavabo", zona: "sanitario", tipo: "numero", unit: "%", decimales: 0,
    rango: `mín. ${T.wc_agua_min_pct} %`, limites: [T.wc_agua_min_pct],
    atencion: (v) => v < T.wc_agua_min_pct,
  },
  {
    key: "extintor_presion_ok", label: "Extintor", zona: "seguridad", tipo: "booleano", unit: "",
    textos: { si: "Presión OK", no: "Sin presión" }, rango: "presión en zona verde", limites: [],
    atencion: (v) => !v,
  },
  {
    key: "salida_emergencia_abierta", label: "Salida de emergencia", zona: "seguridad", tipo: "booleano", unit: "",
    textos: { si: "Abierta", no: "Cerrada" }, rango: "debe estar cerrada", limites: [],
    atencion: (v) => v,
  },
];

export const sensorMeta = (key: SensorKey): SensorMeta => SENSORS.find((m) => m.key === key)!;

/** Sensores que envía hoy el prototipo (Arduino UNO Q). */
export const PROTOTIPO: SensorKey[] = SENSORS.filter((m) => m.prototipo).map((m) => m.key);

/** Segundos que lleva la puerta abierta según el historial (0 si está cerrada). */
export function puertaAbiertaSegundos(history: TelemetryEvent[]): number {
  const last = history.at(-1);
  if (!last?.sensores.wc_puerta_abierta) return 0;
  let desde = last.timestamp;
  for (let i = history.length - 1; i >= 0 && history[i].sensores.wc_puerta_abierta; i--) {
    desde = history[i].timestamp;
  }
  return Math.max(0, (Date.parse(last.timestamp) - Date.parse(desde)) / 1000);
}

/** ¿El autobús reporta este sensor en la lectura? (omitido o null = no instalado / sin lectura). */
export const tieneSensor = (s: Sensores | undefined, key: SensorKey): boolean => s?.[key] !== undefined && s?.[key] !== null;

/** Sensores presentes en una lectura, en el orden del catálogo. */
export const sensoresPresentes = (s: Sensores | undefined): SensorMeta[] => SENSORS.filter((m) => tieneSensor(s, m.key));

/** Estado de un sensor; undefined si el autobús no lo reporta. `puertaSeg` aplica a la puerta del WC. */
export function estadoSensor(key: SensorKey, s: Sensores, puertaSeg = 0): Estado | undefined {
  const v = s[key];
  if (v === undefined || v === null) return undefined;
  const m = sensorMeta(key);
  const atencion = m.tipo === "booleano" ? m.atencion(Boolean(v), puertaSeg) : m.atencion(Number(v));
  return atencion ? "atencion" : "normal";
}

/** Combina estados de una zona: atención si alguno lo está; undefined si no hay sensores. */
export function estadoZona(estados: (Estado | undefined)[]): Estado | undefined {
  const presentes = estados.filter((e): e is Estado => e !== undefined);
  if (presentes.length === 0) return undefined;
  return presentes.includes("atencion") ? "atencion" : "normal";
}

export function formatValor(key: SensorKey, s: Sensores): string {
  const v = s[key];
  if (v === undefined || v === null) return "—";
  const m = sensorMeta(key);
  return m.tipo === "booleano" ? (v ? m.textos.si : m.textos.no) : Number(v).toFixed(m.decimales);
}

export const SEVERIDAD_LABEL: Record<Severidad, string> = {
  info: "Info",
  advertencia: "Advertencia",
  critica: "Crítica",
};

/** Clases de color por severidad (texto + fondo suave). */
export const SEVERIDAD_CLASS: Record<Severidad, string> = {
  info: "text-accent bg-accent-soft",
  advertencia: "text-warn bg-warn-soft",
  critica: "text-bad bg-bad-soft",
};
