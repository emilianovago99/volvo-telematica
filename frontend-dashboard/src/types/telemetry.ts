// Espejo TypeScript del contrato compartido: shared/contracts/README.md §5 (eventos /ws/live).
// Mantener sincronizado con backend-api/app/contracts.py.

export type Severidad = "info" | "advertencia" | "critica";

/**
 * Lectura de sensores. Cada autobús puede tener instalado solo un subconjunto del catálogo
 * (p. ej. un urbano sin sanitario): un sensor ausente llega omitido o como null.
 * Ver docs/sensores-configurables.md.
 */
export interface Sensores {
  // Prototipo (los que envía hoy el Arduino UNO Q)
  ac_temp_c?: number | null;
  wc_nivel_pct?: number | null;
  wc_puerta_abierta?: boolean | null;
  // Resto del catálogo
  luz_interior_lux?: number | null;
  cabina_temp_c?: number | null;
  cabina_humedad_pct?: number | null;
  cabina_co2_ppm?: number | null;
  wc_agua_pct?: number | null;
  extintor_presion_ok?: boolean | null;
  salida_emergencia_abierta?: boolean | null;
}

/** Datos del autobús por CAN (FMS Gateway, ACEA Bus FMS v4); cada campo puede faltar. */
export interface Vehiculo {
  velocidad_kmh?: number;
  motor_rpm?: number;
  puertas_abiertas?: boolean;
  odometro_km?: number;
  motor_horas?: number;
  temp_exterior_c?: number;
}

export interface TelemetryEvent {
  bus_id: string;
  seq: number;
  timestamp: string;
  received_at: string;
  sensores: Sensores;
  /** Datos del autobús leídos del FMS Gateway (solo escucha); ausente si la unidad no tiene FMS. */
  vehiculo?: Vehiculo;
}

export interface AlertEvent {
  bus_id: string;
  seq: number;
  tipo: string;
  severidad: Severidad;
  mensaje: string;
  valor?: number | null; // el backend omite los campos nulos (exclude_none)
  creada_en: string;
}

export interface SecurityEvent {
  tipo: string;
  severidad: Severidad;
  bus_id?: string | null;
  topico?: string | null;
  ocurrido_en: string;
  detalle: Record<string, unknown>;
}

/** Presentación compartida de una empresa (telematica.empresas_perfil). null = valor por defecto. */
export interface EmpresaPerfil {
  id: string;
  nombre: string | null;
  abrev: string | null;
  color: string | null;
  actualizado_en: string | null;
  actualizado_por: string | null;
}

/** Estilo visual (librea) guardado en el servidor (telematica.estilos). Espejo de EstiloBus en contracts.py. */
export interface EstiloBus {
  base: "tec-laguna" | "omnibus" | "generica";
  alta: string;
  baja: string;
  linea: string;
  linea_altura: "media" | "alta";
  franjas: string[];
  trim: string;
  aire: string;
  letrero: string;
  rotulacion: string;
  escudo: boolean;
  /** Arte del costado (dibujo, logo, texto): PNG en data URL; null = sin arte. */
  arte?: string | null;
}

/** Estilo con nombre de la biblioteca (telematica.estilos_biblioteca). */
export interface EstiloLib {
  id: number;
  nombre: string;
  /** null = para todas las empresas. */
  empresa_id: string | null;
  estilo: EstiloBus;
  /** Dónde se usa: "bus:VOLVO-9800-01", "empresa:tec-laguna"… */
  en_uso: string[];
  /** El usuario puede editarlo, renombrarlo y eliminarlo. */
  gestionable: boolean;
  creado_por: string;
  actualizado_por: string;
  actualizado_en: string | null;
}

/** GET /api/estilos: biblioteca visible y qué estilo usa cada empresa / unidad (null o ausente = hereda). */
export interface EstilosDatos {
  biblioteca: EstiloLib[];
  asignaciones: { empresas: Record<string, number | null>; buses: Record<string, number | null> };
}

export interface VersionEstilo {
  id: number;
  accion: "crear" | "editar" | "renombrar" | "eliminar" | "restaurar";
  cambiado_en: string | null;
  cambiado_por: string;
  nombre: string;
  /** Colores de esa versión (sin el arte). */
  resumen: Partial<EstiloBus>;
  tiene_arte: boolean;
}

export type LiveEnvelope =
  | { type: "telemetry"; data: TelemetryEvent }
  | { type: "alert"; data: AlertEvent }
  | { type: "security_event"; data: SecurityEvent }
  | { type: "empresa"; data: EmpresaPerfil }
  | { type: "estilos"; data: { empresas: string[] | null } };

/** Vida útil de un sensor instalado (GET /api/vida-util; backend-api/app/vida_util.py). */
export type EstadoVida = "verde" | "ambar" | "rojo";
export interface VidaUtil {
  id: number;
  bus_id: string;
  sensor: string;
  nombre: string;
  modelo: string;
  unidad: "horas" | "lecturas" | "ciclos";
  vida_nominal: number;
  uso: number;
  pct: number;
  estado: EstadoVida;
  /** Uso por día de la unidad (últimos 7 días); null si aún no hay datos suficientes. */
  ritmo_dia: number | null;
  dias_restantes: number | null;
  /** Fecha estimada en que llega al 100 % (YYYY-MM-DD). */
  fecha_estimada: string | null;
  instalado_en: string;
}

/** Vista Ingeniería (GET /api/ingenieria; backend-api/app/ingenieria.py). */
export interface UsoUnidad {
  bus_id: string;
  aperturas: number;
  agua_l: number;
  recargas: number;
  km: number | null;
  horas_motor: number | null;
  fallas: number;
}
export interface FallaResumen {
  bus_id: string;
  sensor: string;
  nombre: string;
  modelo: string;
  tipo: string;
  como: string;
  veces: number;
  cada_horas: number;
  duracion_s: number;
  ultima: string;
  causa: string;
}
export interface FallaFuncion {
  bus_id: string;
  tipo: string;
  como: string;
  veces: number;
  cada_horas: number;
}
export interface Ingenieria {
  desde: string;
  hasta: string;
  bucket_s: number;
  tanque_l: number;
  unidades: UsoUnidad[];
  serie: { t: string; aperturas: number; agua_l: number }[];
  fallas: FallaResumen[];
  funcion: FallaFuncion[];
}
