// Espejo TypeScript del contrato compartido: shared/contracts/README.md §5 (eventos /ws/live).
// Mantener sincronizado con backend-api/app/contracts.py.

export type Severidad = "info" | "advertencia" | "critica";

export interface Sensores {
  ac_temp_c: number;
  wc_nivel_pct: number;
  wc_puerta_abierta: boolean;
  luz_interior_lux: number;
}

export interface TelemetryEvent {
  bus_id: string;
  seq: number;
  timestamp: string;
  received_at: string;
  sensores: Sensores;
}

export interface AlertEvent {
  bus_id: string;
  seq: number;
  tipo: string;
  severidad: Severidad;
  mensaje: string;
  valor: number | null;
  creada_en: string;
}

export interface SecurityEvent {
  tipo: string;
  severidad: Severidad;
  bus_id: string | null;
  topico: string | null;
  ocurrido_en: string;
  detalle: Record<string, unknown>;
}

export type LiveEnvelope =
  | { type: "telemetry"; data: TelemetryEvent }
  | { type: "alert"; data: AlertEvent }
  | { type: "security_event"; data: SecurityEvent };
