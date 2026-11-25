// Filtros de alertas compartidos por la bitácora general, las alertas de la unidad y los widgets.
// El estado de un filtro se guarda como texto en la configuración del widget (lib/layout.ts), así que
// cada panel recuerda sus filtros por usuario.
import type { AlertEvent, Severidad } from "../types/telemetry";

export type Periodo = "1h" | "6h" | "24h" | "7d";

export const PERIODOS: { id: Periodo; label: string; ms: number }[] = [
  { id: "1h", label: "Última hora", ms: 3_600_000 },
  { id: "6h", label: "Últimas 6 h", ms: 6 * 3_600_000 },
  { id: "24h", label: "Últimas 24 h", ms: 24 * 3_600_000 },
  { id: "7d", label: "Últimos 7 días", ms: 7 * 24 * 3_600_000 },
];
export const periodoMs = (p: Periodo) => PERIODOS.find((x) => x.id === p)!.ms;
export const periodoLabel = (p: Periodo) => PERIODOS.find((x) => x.id === p)!.label;
export const esPeriodo = (v: unknown): v is Periodo => PERIODOS.some((p) => p.id === v);

export const SEVERIDADES: Severidad[] = ["critica", "advertencia", "info"];

export interface AlertFilter {
  /** Vacío = todas. */
  severidades: Severidad[];
  periodo: Periodo;
  /** Código de alerta (`cabina_co2_alto`); vacío = todos. */
  tipo: string;
  /** Empresa (id); vacío = todas. */
  empresa: string;
  /** Unidad; vacío = todas. */
  bus: string;
  /** Búsqueda libre en mensaje, unidad y código. */
  texto: string;
}

export const FILTRO_INICIAL: AlertFilter = { severidades: [], periodo: "24h", tipo: "", empresa: "", bus: "", texto: "" };

/** Lee un filtro guardado en la configuración de un widget (valores desconocidos → por defecto). */
export function filtroDesdeConfig(c: Record<string, string> | undefined): AlertFilter {
  const sev = (c?.severidades ?? "").split(",").filter((s): s is Severidad => SEVERIDADES.includes(s as Severidad));
  return {
    severidades: sev,
    periodo: esPeriodo(c?.periodo) ? c.periodo : FILTRO_INICIAL.periodo,
    tipo: c?.tipo ?? "",
    empresa: c?.empresa ?? "",
    bus: c?.bus ?? "",
    texto: c?.texto ?? "",
  };
}

export const filtroAConfig = (f: AlertFilter): Record<string, string> => ({
  severidades: f.severidades.join(","),
  periodo: f.periodo,
  tipo: f.tipo,
  empresa: f.empresa,
  bus: f.bus,
  texto: f.texto,
});

/** Número de filtros distintos de los por defecto (para el botón "Limpiar"). */
export const filtrosActivos = (f: AlertFilter) =>
  (f.severidades.length ? 1 : 0) + (f.periodo !== FILTRO_INICIAL.periodo ? 1 : 0) + (f.tipo ? 1 : 0) + (f.empresa ? 1 : 0) + (f.bus ? 1 : 0) +
  (f.texto.trim() ? 1 : 0);

// NFKD: quita acentos y convierte "₂" en "2" (buscar "co2" encuentra "CO₂").
const normal = (s: string) => s.normalize("NFKD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/** `empresaDe` = id de la empresa de una unidad (necesario para filtrar por empresa). */
export function filtrarAlertas(
  alerts: AlertEvent[],
  f: AlertFilter,
  now: number,
  empresaDe?: (bus: string) => string | undefined,
): AlertEvent[] {
  const desde = now - periodoMs(f.periodo);
  const q = normal(f.texto.trim());
  return alerts.filter(
    (a) =>
      Date.parse(a.creada_en) >= desde &&
      (f.severidades.length === 0 || f.severidades.includes(a.severidad)) &&
      (!f.tipo || a.tipo === f.tipo) &&
      (!f.empresa || !empresaDe || empresaDe(a.bus_id) === f.empresa) &&
      (!f.bus || a.bus_id === f.bus) &&
      (!q || normal(`${a.mensaje} ${a.bus_id} ${a.tipo} ${tipoLabel(a.tipo)}`).includes(q)),
  );
}

/** Código de alerta → nombre corto (espejo de backend-api/app/alerts/rules.py). */
const TIPO_LABEL: Record<string, string> = {
  ac_temp_alta: "A/C alto",
  ac_temp_baja: "A/C bajo",
  wc_nivel_bajo: "Nivel sanitario bajo",
  wc_puerta_abierta_prolongada: "Puerta WC abierta",
  luz_baja: "Iluminación baja",
  cabina_temp_alta: "Cabina caliente",
  cabina_temp_baja: "Cabina fría",
  cabina_humedad_alta: "Humedad alta",
  cabina_humedad_baja: "Humedad baja",
  cabina_co2_alto: "CO₂ alto",
  wc_agua_baja: "Agua lavabo baja",
  extintor_sin_presion: "Extintor sin presión",
  salida_emergencia_abierta: "Salida de emergencia abierta",
  sin_senal: "Sin señal",
  // Vida útil (backend-api/app/vida_util.py): aviso preventivo y cambio prioritario.
  vida_util_ambar_ac_temp_c: "Vida útil · sensor A/C",
  vida_util_ambar_wc_nivel_pct: "Vida útil · sensor nivel WC",
  vida_util_ambar_wc_puerta_abierta: "Vida útil · sensor puerta WC",
  vida_util_rojo_ac_temp_c: "Cambiar sensor A/C",
  vida_util_rojo_wc_nivel_pct: "Cambiar sensor nivel WC",
  vida_util_rojo_wc_puerta_abierta: "Cambiar sensor puerta WC",
};
export const tipoLabel = (t: string) => TIPO_LABEL[t] ?? t;

// ---------------------------------------------------------------- Exportación CSV

/** Evita inyección de fórmulas al abrir el CSV en una hoja de cálculo (=, +, -, @ al inicio). */
function celda(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

/** Filas → CSV. BOM para que Excel detecte UTF-8 (acentos, CO₂). */
export const csv = (filas: unknown[][]): string => "﻿" + filas.map((f) => f.map(celda).join(",")).join("\r\n");

export function alertasCsv(alerts: AlertEvent[], empresaDe: (bus: string) => string): string {
  return csv([
    ["fecha", "unidad", "empresa", "severidad", "codigo", "alerta", "valor"],
    ...alerts.map((a) => [a.creada_en, a.bus_id, empresaDe(a.bus_id), a.severidad, a.tipo, a.mensaje, a.valor ?? ""]),
  ]);
}

export function descargar(nombre: string, contenido: string, tipo = "text/csv;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([contenido], { type: tipo }));
  const a = document.createElement("a");
  a.href = url;
  a.download = nombre;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------------------------------------------------------- Avisos por rol

/**
 * Categoría de una alerta y si se le avisa a cada rol en pantalla (ventana emergente).
 * Espejo de backend-api/app/notifications/policy.py (categoria / modo): mantener sincronizados.
 */
export type CategoriaAlerta = "seguridad" | "operacion" | "senal" | "mantenimiento" | "info";

export function categoriaAlerta(a: Pick<AlertEvent, "tipo" | "severidad">): CategoriaAlerta {
  if (a.tipo.startsWith("extintor_") || a.tipo.startsWith("salida_emergencia")) return "seguridad";
  if (a.tipo.startsWith("vida_util_")) return "mantenimiento";
  if (a.tipo.startsWith("sin_senal")) return "senal";
  return a.severidad === "info" ? "info" : "operacion";
}

/** Responsable: emergencias, operación y sin señal. Mantenimiento e info, solo en la campana y la bitácora. */
export const avisoEnPantalla = (role: string, a: AlertEvent): boolean =>
  role === "responsable" && ["seguridad", "operacion", "senal"].includes(categoriaAlerta(a));
