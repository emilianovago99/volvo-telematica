// Paneles personalizables: catálogo de widgets por vista, diseño por defecto y guardado por usuario.
//
// - "flota":  resumen de las unidades visibles (KPIs, gráficas de alertas, matriz de sensores, bitácora…).
// - "unidad": detalle de una unidad (alertas, tendencias, histórico, cobertura, estadísticas).
// Cada usuario puede mostrar/ocultar, reordenar y cambiar el ancho de los widgets, y cada widget guarda su
// configuración (sensor, periodo, filtros). En la vista "unidad" el diseño es común a todas las unidades,
// salvo que se marque "diseño propio" para una unidad concreta.
//
// Se guarda en localStorage (preferencia de este navegador). Si no hay almacenamiento, el panel funciona
// igual con el diseño por defecto.
import type { Role } from "../hooks/useSession";

export type Vista = "flota" | "unidad";
export type Ancho = "tercio" | "mitad" | "dos_tercios" | "completo";

export const ANCHOS: { id: Ancho; label: string; span: string }[] = [
  { id: "tercio", label: "1/3", span: "lg:col-span-2" },
  { id: "mitad", label: "1/2", span: "lg:col-span-3" },
  { id: "dos_tercios", label: "2/3", span: "lg:col-span-4" },
  { id: "completo", label: "Completo", span: "lg:col-span-6" },
];

export interface WidgetItem {
  id: string;
  ancho: Ancho;
  visible: boolean;
  config: Record<string, string>;
}

export interface WidgetDef {
  id: string;
  vista: Vista;
  titulo: string;
  descripcion: string;
  roles: Role[];
  ancho: Ancho;
  /** Ancho por defecto distinto según el rol (p. ej. el chofer tiene pocos paneles y van más anchos). */
  anchoPorRol?: Partial<Record<Role, Ancho>>;
  visible?: boolean; // por defecto true
  config?: Record<string, string>;
  /** Roles para los que el panel empieza oculto (disponible en "Personalizar"). */
  ocultoPara?: Role[];
  /** Siempre disponible para sus roles, sin depender de los permisos de vista (resúmenes de datos que ya ve). */
  siempre?: boolean;
}

// `roles` = a quién PUEDE mostrarse el panel; qué ve realmente cada responsable o chofer lo deciden los
// permisos de vista (backend-api/app/security/permisos.py, OTORGABLES). Mantener ambos sincronizados.
const TODOS: Role[] = ["tecnico", "responsable", "chofer"];
const GESTION: Role[] = ["tecnico", "responsable"];

/** Orden = orden por defecto. */
export const WIDGETS: WidgetDef[] = [
  // ---------------------------------------------------------------- Flota
  { id: "inicio", vista: "flota", titulo: "Resumen", descripcion: "Lo importante al entrar: estado general y qué atender",
    roles: GESTION, ancho: "completo", siempre: true },
  { id: "modelos", vista: "flota", titulo: "Comparativa por modelo", descripcion: "Alertas por unidad y componentes que fallan en cada modelo",
    roles: ["tecnico"], ancho: "completo", config: { periodo: "7d" } },
  { id: "kpis", vista: "flota", titulo: "Indicadores", descripcion: "Unidades reportando, en atención y alertas del día",
    roles: GESTION, ancho: "completo" },
  { id: "empresas", vista: "flota", titulo: "Comparativa de empresas", descripcion: "Estado y alertas por empresa (vista global)",
    roles: ["tecnico"], ancho: "completo" },
  { id: "alertas_tiempo", vista: "flota", titulo: "Alertas en el tiempo", descripcion: "Alertas por hora o por día, por severidad o por empresa",
    roles: GESTION, ancho: "mitad", config: { periodo: "24h", agrupar: "severidad" } },
  { id: "alertas_tipo", vista: "flota", titulo: "Alertas por tipo", descripcion: "Qué falla más; clic para filtrar la bitácora",
    roles: GESTION, ancho: "mitad", config: { periodo: "7d" } },
  { id: "matriz", vista: "flota", titulo: "Estado de sensores", descripcion: "Cada unidad × cada sensor, en vivo",
    roles: GESTION, ancho: "dos_tercios" },
  { id: "ranking", vista: "flota", titulo: "Unidades con más alertas", descripcion: "Clic para abrir la unidad",
    roles: GESTION, ancho: "tercio", config: { periodo: "7d" } },
  { id: "bitacora", vista: "flota", titulo: "Bitácora de alertas", descripcion: "Todas las alertas con filtros y exportación",
    roles: GESTION, ancho: "completo" },
  { id: "vida_resumen", vista: "flota", titulo: "Vida útil: resumen de la flota", descripcion: "Por tipo de sensor: desgaste, qué cambiar y cambios previstos por mes",
    roles: ["tecnico"], ancho: "completo" },
  { id: "vida_util", vista: "flota", titulo: "Vida útil de sensores", descripcion: "Posventa: qué sensor cambiar y cuándo",
    roles: GESTION, ancho: "completo", ocultoPara: ["tecnico"] },
  { id: "ingenieria", vista: "flota", titulo: "Ingeniería: fallas y uso", descripcion: "Qué falló, cómo, cada cuánto y por qué; aperturas y agua",
    roles: ["tecnico"], ancho: "completo", config: { horas: "24" } },
  { id: "ciberseguridad", vista: "flota", titulo: "Ciberseguridad", descripcion: "Mensajes rechazados por el servidor",
    roles: ["tecnico"], ancho: "completo" },
  // ---------------------------------------------------------------- Unidad
  { id: "alertas", vista: "unidad", titulo: "Alertas", descripcion: "Alertas de la unidad con filtros",
    roles: TODOS, ancho: "tercio", anchoPorRol: { chofer: "dos_tercios" } },
  { id: "tendencias", vista: "unidad", titulo: "Tendencias en vivo", descripcion: "Últimos 30 min, lectura por lectura",
    roles: TODOS, ancho: "dos_tercios" },
  { id: "historico", vista: "unidad", titulo: "Histórico", descripcion: "Promedio, mínimo y máximo de 1 h a 7 días",
    roles: TODOS, ancho: "completo", config: { sensor: "", horas: "24" } },
  { id: "estadisticas", vista: "unidad", titulo: "Estadísticas por sensor", descripcion: "Mínimo, promedio, máximo y tiempo fuera de rango",
    roles: TODOS, ancho: "dos_tercios", config: { horas: "24" } },
  { id: "vehiculo", vista: "unidad", titulo: "Datos del autobús (CAN)", descripcion: "Velocidad, motor y puertas del FMS Gateway",
    roles: TODOS, ancho: "tercio" },
  { id: "desgaste", vista: "unidad", titulo: "Vida útil", descripcion: "Desgaste de cada sensor de la unidad",
    roles: TODOS, ancho: "tercio" },
  { id: "cobertura", vista: "unidad", titulo: "Conectividad", descripcion: "Lecturas recibidas y huecos sin datos",
    roles: TODOS, ancho: "tercio", config: { horas: "24" } },
];

export const widgetDef = (id: string) => WIDGETS.find((w) => w.id === id);

/**
 * Widgets que el usuario puede usar: los de su rol en esa vista, limitados por los permisos que le otorgaron
 * (`otorgados`; undefined = sin restricción, p. ej. técnico o backend anterior).
 */
export const permitidos = (vista: Vista, role: Role, otorgados?: readonly string[]) =>
  WIDGETS.filter((w) => w.vista === vista && w.roles.includes(role) && (w.siempre || !otorgados || otorgados.includes(w.id)));

// ---------------------------------------------------------------- Pestañas (capas)
//
// Capa 1 = "Inicio" (lo que se necesita al entrar). Capa 2 = el resto de pestañas, por tema. Capa 3 = el
// detalle de una unidad (pestaña con `unidad: true`). Un widget que no está en ninguna pestaña del rol no se
// muestra. El chofer no tiene pestañas: solo ve su unidad.
export type PestanaId =
  | "inicio" | "unidades" | "mantenimiento" | "alertas" | "analisis" | "modelos" | "componentes" | "seguridad" | "auditoria";

export interface Pestana {
  id: PestanaId;
  label: string;
  /** Widgets de la vista "flota" de esta pestaña, en este orden de prioridad. */
  widgets: string[];
  /** Muestra el selector de unidades y el detalle de la unidad elegida. */
  unidad?: boolean;
}

export const PESTANAS: Record<"tecnico" | "responsable", Pestana[]> = {
  // Operación: qué unidades están bien, cuáles requieren servicio y por qué.
  responsable: [
    { id: "inicio", label: "Inicio", widgets: ["inicio"] },
    { id: "unidades", label: "Unidades", widgets: ["matriz"], unidad: true },
    { id: "mantenimiento", label: "Mantenimiento", widgets: ["vida_util"] },
    { id: "alertas", label: "Alertas", widgets: ["bitacora"] },
    { id: "analisis", label: "Análisis", widgets: ["kpis", "alertas_tiempo", "alertas_tipo", "ranking"] },
  ],
  // Producto: qué falla, en qué modelo y componente, para tomar decisiones.
  tecnico: [
    { id: "inicio", label: "Inicio", widgets: ["inicio"] },
    { id: "modelos", label: "Modelos", widgets: ["modelos", "empresas"] },
    { id: "componentes", label: "Componentes", widgets: ["alertas_tipo", "alertas_tiempo", "ingenieria"] },
    // Posventa: desgaste de los sensores en toda la flota (qué cambiar y cuándo).
    { id: "mantenimiento", label: "Vida útil", widgets: ["vida_resumen", "vida_util"] },
    { id: "unidades", label: "Unidades", widgets: ["matriz", "ranking", "bitacora"], unidad: true },
    { id: "seguridad", label: "Seguridad", widgets: ["ciberseguridad"] },
    { id: "auditoria", label: "Auditoría", widgets: [] },
  ],
};

export const pestanasDe = (role: Role): Pestana[] => (role === "tecnico" || role === "responsable" ? PESTANAS[role] : []);

const anchoDe = (w: WidgetDef, role: Role): Ancho => w.anchoPorRol?.[role] ?? w.ancho;
const visiblePorDefecto = (w: WidgetDef, role: Role) => !w.ocultoPara?.includes(role) && (w.visible ?? true);

/**
 * Enfoque de cada rol: qué va primero y qué arranca oculto (el usuario puede mostrarlo o reordenarlo).
 *  - técnico = Ingeniería: qué falla, cómo, cada cuánto y por qué; datos del autobús por CAN.
 *  - responsable = Posventa: vida útil de los sensores y qué cambiar en el próximo servicio.
 */
const ENFOQUE: Partial<Record<Role, Partial<Record<Vista, { orden: string[]; ocultos: string[] }>>>> = {
  tecnico: {
    flota: {
      orden: ["kpis", "ingenieria", "vida_util", "empresas", "matriz", "alertas_tipo", "bitacora", "ciberseguridad", "alertas_tiempo", "ranking"],
      ocultos: ["alertas_tiempo", "ranking"],
    },
    unidad: { orden: ["vehiculo", "tendencias", "desgaste", "alertas", "historico", "cobertura", "estadisticas"], ocultos: ["estadisticas"] },
  },
  responsable: {
    flota: { orden: ["kpis", "vida_util", "matriz", "bitacora", "alertas_tipo", "ranking", "alertas_tiempo"], ocultos: ["alertas_tiempo"] },
    unidad: { orden: ["desgaste", "alertas", "vehiculo", "tendencias", "historico", "cobertura", "estadisticas"], ocultos: ["estadisticas"] },
  },
};

const visibleDe = (w: WidgetDef, vista: Vista, role: Role) =>
  visiblePorDefecto(w, role) && !(ENFOQUE[role]?.[vista]?.ocultos.includes(w.id) ?? false);

function enOrden(defs: WidgetDef[], vista: Vista, role: Role): WidgetDef[] {
  const orden = ENFOQUE[role]?.[vista]?.orden;
  if (!orden) return defs;
  const pos = (id: string) => (orden.includes(id) ? orden.indexOf(id) : orden.length);
  return [...defs].sort((a, b) => pos(a.id) - pos(b.id));
}

export const layoutPorDefecto = (vista: Vista, role: Role, otorgados?: readonly string[]): WidgetItem[] =>
  enOrden(permitidos(vista, role, otorgados), vista, role).map((w) => ({
    id: w.id, ancho: anchoDe(w, role), visible: visibleDe(w, vista, role), config: { ...w.config },
  }));

const esAncho = (v: unknown): v is Ancho => ANCHOS.some((a) => a.id === v);

/**
 * Valida un diseño guardado: descarta widgets desconocidos o no permitidos para el rol, corrige valores
 * inválidos y añade al final los widgets nuevos que el usuario aún no tenía.
 */
export function normalizar(raw: unknown, vista: Vista, role: Role, otorgados?: readonly string[]): WidgetItem[] {
  const defs = permitidos(vista, role, otorgados);
  const out: WidgetItem[] = [];
  if (Array.isArray(raw)) {
    for (const r of raw) {
      if (typeof r !== "object" || r === null) continue;
      const def = defs.find((d) => d.id === (r as { id?: unknown }).id);
      if (!def || out.some((o) => o.id === def.id)) continue;
      const { ancho, visible, config } = r as { ancho?: unknown; visible?: unknown; config?: unknown };
      const cfg: Record<string, string> = { ...def.config };
      if (typeof config === "object" && config !== null) {
        for (const [k, v] of Object.entries(config)) if (typeof v === "string") cfg[k] = v;
      }
      out.push({ id: def.id, ancho: esAncho(ancho) ? ancho : anchoDe(def, role), visible: visible !== false, config: cfg });
    }
  }
  for (const d of enOrden(defs, vista, role)) {
    if (!out.some((o) => o.id === d.id)) out.push({ id: d.id, ancho: anchoDe(d, role), visible: visibleDe(d, vista, role), config: { ...d.config } });
  }
  return out;
}

// ---------------------------------------------------------------- Almacenamiento

// v2: diseño enfocado por rol (Ingeniería / Posventa). Los diseños v1 guardados se ignoran una vez.
const PREFIJO = "volvo.panel.v2";
export const claveVista = (usuario: string, vista: Vista) => `${PREFIJO}.${usuario}.${vista}`;
export const claveUnidad = (usuario: string, bus: string) => `${PREFIJO}.${usuario}.unidad.${bus}`;

export function leer(clave: string): unknown {
  try {
    const v = localStorage.getItem(clave);
    return v ? JSON.parse(v) : undefined;
  } catch {
    return undefined;
  }
}

export function escribir(clave: string, valor: unknown | undefined) {
  try {
    if (valor === undefined) localStorage.removeItem(clave);
    else localStorage.setItem(clave, JSON.stringify(valor));
  } catch {
    /* sin almacenamiento: el cambio dura hasta recargar */
  }
}
