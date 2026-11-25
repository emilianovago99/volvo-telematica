// Confiabilidad por modelo y componente (vista del técnico): qué modelo falla más y en qué.
//
// Todas las comparaciones van NORMALIZADAS por unidad (alertas por unidad al día, % de unidades afectadas):
// si no, el modelo con más unidades siempre parecería el peor.
import { csv } from "./alertFilters";
import { MODELOS, type Modelo, type ModeloId } from "./flota";
import type { Zona } from "./sensors";
import type { PestanaId } from "./layout";
import type { AlertEvent, VidaUtil } from "../types/telemetry";

// ---------------------------------------------------------------- Componentes

export type ComponenteId = Zona | "sensores";

export const COMPONENTES: { id: ComponenteId; label: string }[] = [
  { id: "clima", label: "Aire acondicionado" },
  { id: "sanitario", label: "Sanitario" },
  { id: "iluminacion", label: "Iluminación" },
  { id: "cabina", label: "Ambiente de cabina" },
  { id: "seguridad", label: "Equipo de seguridad" },
  { id: "sensores", label: "Sensores (vida útil)" },
];
export const componenteLabel = (id: ComponenteId) => COMPONENTES.find((c) => c.id === id)?.label ?? id;

/** Componente al que pertenece un código de alerta (espejo de backend-api/app/alerts/rules.py). */
export function componenteDe(tipo: string): ComponenteId | undefined {
  if (tipo.startsWith("vida_util_")) return "sensores";
  if (tipo.startsWith("ac_")) return "clima";
  if (tipo.startsWith("wc_")) return "sanitario";
  if (tipo.startsWith("luz_")) return "iluminacion";
  if (tipo.startsWith("cabina_")) return "cabina";
  if (tipo.startsWith("extintor_") || tipo.startsWith("salida_")) return "seguridad";
  return undefined;
}

/** "9800 DD 6x2" */
export const nombreCorto = (m: Modelo) => `${m.nombre.replace("Volvo ", "")}${m.id === "9800-dd" ? "" : ` ${m.traccion}`}`;

// ---------------------------------------------------------------- Métricas

const DIA = 86_400_000;

export interface UnidadModelo {
  id: string;
  status: "normal" | "atencion" | "sin_datos";
  stale: boolean;
}

export interface MetricaModelo {
  modelo: Modelo;
  unidades: string[];
  reportando: number;
  alertas: number;
  /** Alertas por unidad al día en el periodo. */
  porUnidadDia: number;
  /** Lo mismo en el periodo anterior (undefined si no hay datos para comparar). */
  previo?: number;
  /** Unidades con al menos una alerta de cada componente en el periodo. */
  afectadas: Partial<Record<ComponenteId, string[]>>;
  /** Componente con más unidades afectadas. */
  peor?: ComponenteId;
}

export function metricasPorModelo(
  units: UnidadModelo[],
  alerts: AlertEvent[],
  modeloDe: (bus: string) => Modelo,
  now: number,
  dias: number,
): MetricaModelo[] {
  const desde = now - dias * DIA;
  const desdePrevio = desde - dias * DIA;
  const grupos = new Map<ModeloId, UnidadModelo[]>();
  for (const u of units) {
    const id = modeloDe(u.id).id;
    grupos.set(id, [...(grupos.get(id) ?? []), u]);
  }
  return [...grupos.entries()]
    .map(([id, us]) => {
      const ids = new Set(us.map((u) => u.id));
      const propias = alerts.filter((a) => ids.has(a.bus_id));
      const actuales = propias.filter((a) => Date.parse(a.creada_en) >= desde);
      const previas = propias.filter((a) => {
        const t = Date.parse(a.creada_en);
        return t >= desdePrevio && t < desde;
      });
      const afectadas: MetricaModelo["afectadas"] = {};
      for (const a of actuales) {
        const c = componenteDe(a.tipo);
        if (!c) continue;
        const lista = (afectadas[c] ??= []);
        if (!lista.includes(a.bus_id)) lista.push(a.bus_id);
      }
      const peor = (Object.entries(afectadas) as [ComponenteId, string[]][]).sort((x, y) => y[1].length - x[1].length)[0]?.[0];
      return {
        modelo: MODELOS[id],
        unidades: us.map((u) => u.id).sort(),
        reportando: us.filter((u) => u.status !== "sin_datos" && !u.stale).length,
        alertas: actuales.length,
        porUnidadDia: actuales.length / us.length / dias,
        previo: previas.length ? previas.length / us.length / dias : undefined,
        afectadas,
        peor,
      };
    })
    .sort((a, b) => b.porUnidadDia - a.porUnidadDia);
}

/** Promedio de la flota (alertas por unidad al día), ponderado por unidades. */
export function promedioFlota(m: MetricaModelo[]): number {
  const unidades = m.reduce((n, x) => n + x.unidades.length, 0);
  return unidades ? m.reduce((n, x) => n + x.porUnidadDia * x.unidades.length, 0) / unidades : 0;
}

// ---------------------------------------------------------------- Hallazgos

export interface Hallazgo {
  tono: "bad" | "warn";
  texto: string;
  /** A dónde lleva al hacer clic. */
  destino: PestanaId;
}

const pct = (n: number) => `${Math.round(n * 100)} %`;

/**
 * Lo que el técnico debería revisar, calculado solo:
 *  - un componente que falla en la mitad o más de las unidades de un modelo (mínimo 2 unidades): problema de
 *    producto, no de una unidad;
 *  - un modelo con 1.5× o más alertas por unidad que el promedio de la flota;
 *  - sensores al final de su vida útil (≥ 90 %: cambio prioritario; ≥ 80 %: aviso);
 *  - unidades sin señal y mensajes rechazados (posible ataque).
 */
export function hallazgos(
  m: MetricaModelo[],
  sinSenal: number,
  bloqueados: number | undefined,
  dias: number,
  vida: VidaUtil[] = [],
): Hallazgo[] {
  const out: Hallazgo[] = [];
  if (bloqueados) {
    out.push({ tono: "bad", texto: `${bloqueados} mensajes rechazados en 24 h: posible ataque o equipo mal configurado`, destino: "seguridad" });
  }
  const prom = promedioFlota(m);
  for (const x of m) {
    if (m.length > 1 && prom > 0 && x.porUnidadDia >= prom * 1.5) {
      out.push({
        tono: "warn",
        texto: `${nombreCorto(x.modelo)}: ${(x.porUnidadDia / prom).toFixed(1)}× más alertas por unidad que el promedio de la flota`,
        destino: "modelos",
      });
    }
    for (const c of COMPONENTES) {
      const af = x.afectadas[c.id]?.length ?? 0;
      if (af >= 2 && af / x.unidades.length >= 0.5) {
        out.push({
          tono: c.id === "seguridad" ? "bad" : "warn",
          texto: `${nombreCorto(x.modelo)}: ${c.label.toLowerCase()} con alertas en ${af} de ${x.unidades.length} unidades (${pct(af / x.unidades.length)}) en ${dias === 1 ? "24 h" : `${dias} días`}`,
          destino: "modelos",
        });
      }
    }
  }
  const rojo = vida.filter((v) => v.estado === "rojo").length;
  const ambar = vida.filter((v) => v.estado === "ambar").length;
  if (rojo || ambar) {
    const partes = [
      rojo && `${rojo} ${rojo === 1 ? "sensor" : "sensores"} al 90 % o más de su vida útil (cambio prioritario)`,
      ambar && `${ambar} al 80 %`,
    ].filter(Boolean);
    out.push({ tono: "warn", texto: partes.join(" · "), destino: "mantenimiento" });
  }
  if (sinSenal) out.push({ tono: "warn", texto: `${sinSenal} ${sinSenal === 1 ? "unidad" : "unidades"} sin señal`, destino: "unidades" });
  return out.sort((a, b) => (a.tono === b.tono ? 0 : a.tono === "bad" ? -1 : 1));
}

// ---------------------------------------------------------------- Reporte

/** Reporte por modelo (CSV): métricas y % de unidades afectadas por componente. */
export function reporteModelosCsv(m: MetricaModelo[], dias: number): string {
  return csv([
    [
      "modelo",
      "unidades",
      "reportando",
      `alertas (${dias} d)`,
      "alertas por unidad al dia",
      "periodo anterior",
      "componente que mas falla",
      ...COMPONENTES.map((c) => `% unidades afectadas: ${c.label}`),
    ],
    ...m.map((x) => [
      `${x.modelo.nombre} ${x.modelo.traccion}${x.modelo.pisos === 2 ? " 2 pisos" : ""}`,
      x.unidades.length,
      x.reportando,
      x.alertas,
      x.porUnidadDia.toFixed(2),
      x.previo === undefined ? "" : x.previo.toFixed(2),
      x.peor ? componenteLabel(x.peor) : "",
      ...COMPONENTES.map((c) => Math.round(((x.afectadas[c.id]?.length ?? 0) / x.unidades.length) * 100)),
    ]),
  ]);
}
