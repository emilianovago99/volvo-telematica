// Metadatos y umbrales de los sensores de carrocería.
// Los umbrales son espejo de backend-api/app/alerts/rules.py (Thresholds): mantener sincronizados.
import type { Sensores, Severidad, TelemetryEvent } from "../types/telemetry";

export const THRESHOLDS = {
  ac_temp_max_c: 28,
  ac_temp_min_c: 16,
  wc_nivel_min_pct: 15,
  wc_puerta_abierta_max_s: 600,
  luz_min_lux: 50,
} as const;

export type SensorKey = keyof Sensores;
export type Estado = "normal" | "atencion";

export interface SensorMeta {
  key: SensorKey;
  label: string;
  unit: string;
  /** Rango aceptable para describir el umbral en la UI. */
  rango: string;
  /** Líneas de umbral a dibujar en la gráfica de tendencias. */
  limites: number[];
}

export const SENSORS: SensorMeta[] = [
  {
    key: "ac_temp_c",
    label: "Aire acondicionado",
    unit: "°C",
    rango: `${THRESHOLDS.ac_temp_min_c}–${THRESHOLDS.ac_temp_max_c} °C`,
    limites: [THRESHOLDS.ac_temp_min_c, THRESHOLDS.ac_temp_max_c],
  },
  {
    key: "wc_nivel_pct",
    label: "Nivel sanitario",
    unit: "%",
    rango: `mín. ${THRESHOLDS.wc_nivel_min_pct} %`,
    limites: [THRESHOLDS.wc_nivel_min_pct],
  },
  {
    key: "wc_puerta_abierta",
    label: "Puerta sanitario",
    unit: "",
    rango: `abierta máx. ${THRESHOLDS.wc_puerta_abierta_max_s / 60} min`,
    limites: [],
  },
  {
    key: "luz_interior_lux",
    label: "Iluminación interior",
    unit: "lx",
    rango: `mín. ${THRESHOLDS.luz_min_lux} lx`,
    limites: [THRESHOLDS.luz_min_lux],
  },
];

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

/** Estado de un sensor; undefined si el autobús no lo reporta. */
export function estadoSensor(key: SensorKey, s: Sensores, puertaSeg = 0): Estado | undefined {
  switch (key) {
    case "ac_temp_c":
      if (s.ac_temp_c == null) return undefined;
      return s.ac_temp_c < THRESHOLDS.ac_temp_min_c || s.ac_temp_c > THRESHOLDS.ac_temp_max_c ? "atencion" : "normal";
    case "wc_nivel_pct":
      if (s.wc_nivel_pct == null) return undefined;
      return s.wc_nivel_pct < THRESHOLDS.wc_nivel_min_pct ? "atencion" : "normal";
    case "wc_puerta_abierta":
      if (s.wc_puerta_abierta == null) return undefined;
      return puertaSeg > THRESHOLDS.wc_puerta_abierta_max_s ? "atencion" : "normal";
    case "luz_interior_lux":
      if (s.luz_interior_lux == null) return undefined;
      return s.luz_interior_lux < THRESHOLDS.luz_min_lux ? "atencion" : "normal";
  }
}

/** Combina estados de una zona: atención si alguno lo está; undefined si no hay sensores. */
export function estadoZona(estados: (Estado | undefined)[]): Estado | undefined {
  const presentes = estados.filter((e): e is Estado => e !== undefined);
  if (presentes.length === 0) return undefined;
  return presentes.includes("atencion") ? "atencion" : "normal";
}

export function formatValor(key: SensorKey, s: Sensores): string {
  switch (key) {
    case "ac_temp_c":
      return s.ac_temp_c == null ? "—" : s.ac_temp_c.toFixed(1);
    case "wc_nivel_pct":
      return s.wc_nivel_pct == null ? "—" : Math.round(s.wc_nivel_pct).toString();
    case "wc_puerta_abierta":
      return s.wc_puerta_abierta == null ? "—" : s.wc_puerta_abierta ? "Abierta" : "Cerrada";
    case "luz_interior_lux":
      return s.luz_interior_lux == null ? "—" : Math.round(s.luz_interior_lux).toString();
  }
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
