import type { EstiloBus, EstiloLib, EstilosDatos } from "../types/telemetry";

// Configuración visual de la flota: modelo de cada autobús y librea de cada empresa.
//
// El modelo de cada unidad viene de la BD (telematica.buses.modelo, vía GET /api/buses). MODELO_POR_BUS
// solo cubre el modo demo y las unidades que aún no están registradas o tienen un modelo desconocido.

// ---------------------------------------------------------------- Modelos (ficha "Autobuses integrales foráneos")
export type ModeloId = "9800-4x2" | "9800-6x2" | "9800-dd";

export interface Modelo {
  id: ModeloId;
  nombre: string;
  traccion: "4x2" | "6x2";
  largo: number; // metros
  pisos: 1 | 2;
  ejes: 2 | 3;
}

export const MODELOS: Record<ModeloId, Modelo> = {
  "9800-4x2": { id: "9800-4x2", nombre: "Volvo 9800", traccion: "4x2", largo: 13.2, pisos: 1, ejes: 2 },
  "9800-6x2": { id: "9800-6x2", nombre: "Volvo 9800", traccion: "6x2", largo: 14.0, pisos: 1, ejes: 3 },
  "9800-dd": { id: "9800-dd", nombre: "Volvo 9800 DD", traccion: "6x2", largo: 15.0, pisos: 2, ejes: 3 },
};

/** Modelo de cada unidad (las de assignments.json + las solo-demo). */
const MODELO_POR_BUS: Record<string, ModeloId> = {
  "VOLVO-9800-01": "9800-4x2",
  "VOLVO-9800-02": "9800-dd",
  "VOLVO-9800-03": "9800-6x2",
  "VOLVO-9800-04": "9800-6x2",
  "VOLVO-9800-05": "9800-dd",
  "VOLVO-9800-06": "9800-6x2",
};

const esModeloId = (v: string | null | undefined): v is ModeloId => !!v && v in MODELOS;

/** `desdeBackend` = telematica.buses.modelo; se usa si es un modelo conocido. */
export const modeloDe = (busId: string | undefined, desdeBackend?: string | null): Modelo =>
  MODELOS[esModeloId(desdeBackend) ? desdeBackend : (busId && MODELO_POR_BUS[busId]) || "9800-4x2"];

/** "Volvo 9800 DD · 6x2 · 15.0 m · 2 pisos" */
export const describirModelo = (m: Modelo) =>
  `${m.nombre} · ${m.traccion} · ${m.largo.toFixed(1)} m · ${m.pisos} ${m.pisos === 1 ? "piso" : "pisos"}`;

// ---------------------------------------------------------------- Libreas (colores por empresa)
export type LibreaId = "tec-laguna" | "omnibus" | "generica";

export interface Librea {
  id: LibreaId;
  /** Parte alta de la carrocería (marcos de ventana, techo, frente superior). */
  alta: string;
  /** Faldón y cintura (parte baja). */
  baja: string;
  /** Línea a lo largo del costado y su altura: "media" (en la cintura) o "alta" (bajo las ventanas). */
  linea: { color: string; altura: "media" | "alta" };
  /** Franjas diagonales en la parte trasera del costado (de abajo hacia atrás). */
  franjas?: string[];
  trim: string; // pilares, marcos, defensas
  vidrio: string;
  rin: string;
  aire: string; // carcasa del equipo de A/C del techo
  letrero: string; // color del letrero de ruta (emisivo)
  rotulacion: string; // color de la rotulación VOLVO
  escudo?: "gatos-negros";
  /** Arte del costado (PNG en data URL), sobre la pintura. */
  arte?: string;
}

export const LIBREAS: Record<LibreaId, Librea> = {
  // Dorado champaña con detalles negros y el escudo de los Gatos Negros.
  "tec-laguna": {
    id: "tec-laguna",
    alta: "#c9b27c",
    baja: "#b59c66",
    linea: { color: "#15171a", altura: "media" },
    trim: "#16181b",
    vidrio: "#0f161b",
    rin: "#e3e6ea",
    aire: "#d3bd88",
    letrero: "#22c55e",
    rotulacion: "#16181b",
    escudo: "gatos-negros",
  },
  // Plateado arriba, azul marino abajo, franjas diagonales azules y línea roja bajo las ventanas.
  omnibus: {
    id: "omnibus",
    alta: "#dfe3e8",
    baja: "#1e3a78",
    linea: { color: "#c8102e", altura: "alta" },
    franjas: ["#3f74d6", "#8db0ec", "#d4e2f7"],
    trim: "#1b1f26",
    vidrio: "#0c1219",
    rin: "#e8ebef",
    aire: "#e6e9ed",
    letrero: "#f59e0b",
    rotulacion: "#eef1f4",
  },
  // Unidades de empresas sin librea configurada.
  generica: {
    id: "generica",
    alta: "#f1f3f5",
    baja: "#3b424c",
    linea: { color: "#1d4ed8", altura: "media" }, // azul rey de Linked Buses
    trim: "#2a2f36",
    vidrio: "#1f2d38",
    rin: "#b9c0c8",
    aire: "#e2e5e9",
    letrero: "#22c55e",
    rotulacion: "#2a2f36",
  },
};

const LIBREA_POR_EMPRESA: Record<string, LibreaId> = {
  "tec-laguna": "tec-laguna",
  omnibus: "omnibus",
};

export const libreaDe = (empresaId: string | undefined): Librea =>
  LIBREAS[(empresaId && LIBREA_POR_EMPRESA[empresaId]) || "generica"];

// ---------------------------------------------------------------- Estilos personalizados (servidor)
// Los estilos guardados (telematica.estilos) se aplican así: unidad → su empresa → estilo predeterminado.

/** Estilo editable a partir de una librea predefinida (punto de partida del editor). */
export function libreaAEstilo(l: Librea): EstiloBus {
  return {
    base: l.id,
    alta: l.alta,
    baja: l.baja,
    linea: l.linea.color,
    linea_altura: l.linea.altura,
    franjas: l.franjas ?? [],
    trim: l.trim,
    aire: l.aire,
    letrero: l.letrero,
    rotulacion: l.rotulacion,
    escudo: l.escudo === "gatos-negros",
    arte: l.arte ?? null,
  };
}

/** Librea para el 3D: los colores del estilo sobre su base (que aporta vidrios y rines). */
export function estiloALibrea(e: EstiloBus): Librea {
  const base = LIBREAS[e.base] ?? LIBREAS.generica;
  return {
    ...base,
    alta: e.alta,
    baja: e.baja,
    linea: { color: e.linea, altura: e.linea_altura },
    franjas: e.franjas.length ? e.franjas : undefined,
    trim: e.trim,
    aire: e.aire,
    letrero: e.letrero,
    rotulacion: e.rotulacion,
    escudo: e.escudo ? "gatos-negros" : undefined,
    arte: e.arte ?? undefined,
  };
}

export type { EstilosDatos };
export const ESTILOS_VACIOS: EstilosDatos = { biblioteca: [], asignaciones: { empresas: {}, buses: {} } };

/** Estilo efectivo de una unidad y de dónde viene (unidad → su empresa → predeterminado de la empresa). */
export function estiloEfectivo(
  datos: EstilosDatos,
  empresaId: string | undefined,
  busId: string | undefined,
): { estilo: EstiloBus; origen: "unidad" | "empresa" | "predeterminado"; lib?: EstiloLib } {
  const porId = (id: number | null | undefined) => (id == null ? undefined : datos.biblioteca.find((e) => e.id === id));
  const deUnidad = busId ? porId(datos.asignaciones.buses[busId]) : undefined;
  if (deUnidad) return { estilo: deUnidad.estilo, origen: "unidad", lib: deUnidad };
  const deEmpresa = empresaId ? porId(datos.asignaciones.empresas[empresaId]) : undefined;
  if (deEmpresa) return { estilo: deEmpresa.estilo, origen: "empresa", lib: deEmpresa };
  return { estilo: libreaAEstilo(libreaDe(empresaId)), origen: "predeterminado" };
}

export const libreaPara = (datos: EstilosDatos, empresaId: string | undefined, busId: string | undefined): Librea =>
  estiloALibrea(estiloEfectivo(datos, empresaId, busId).estilo);
