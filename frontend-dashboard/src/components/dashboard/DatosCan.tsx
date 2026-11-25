// Datos del autobús leídos por CAN del FMS Gateway (solo escucha): velocidad, motor, puertas y más.
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { formatRelativo } from "../../lib/format";
import type { TelemetryEvent, Vehiculo } from "../../types/telemetry";

const C = { line: "#e3e6ea", subtle: "#5f6774", accent: "#0b6b7d", warn: "#8a5700" };
const AXIS = { fontSize: 11, fill: C.subtle };
const TOOLTIP = { border: `1px solid ${C.line}`, borderRadius: 6, fontSize: 12, boxShadow: "0 2px 8px rgb(0 0 0 / 0.06)" };
const n0 = new Intl.NumberFormat("es-MX", { maximumFractionDigits: 0 });
const n1 = new Intl.NumberFormat("es-MX", { maximumFractionDigits: 1 });
const hora = new Intl.DateTimeFormat("es-MX", { hour: "2-digit", minute: "2-digit" });

function Tile({ label, valor, unidad, nota, tono = "normal" }: {
  label: string;
  valor: string;
  unidad?: string;
  nota?: string;
  tono?: "normal" | "ok" | "warn" | "muted";
}) {
  const color = { normal: "text-ink", ok: "text-ok", warn: "text-warn", muted: "text-muted" }[tono];
  return (
    <div className="min-w-0 rounded-lg bg-canvas px-3 py-2">
      <p className="text-xs text-muted">{label}</p>
      <p className={`tabular text-lg font-semibold ${color}`}>
        {valor}
        {unidad && <span className="ml-1 text-xs font-normal text-muted">{unidad}</span>}
      </p>
      {nota && <p className={`text-xs ${tono === "warn" ? "text-warn" : "text-muted"}`}>{nota}</p>}
    </div>
  );
}

/** Último bloque `vehiculo` recibido y cuándo llegó. */
export function ultimoVehiculo(history: TelemetryEvent[]): { v: Vehiculo; recibido: string } | undefined {
  for (let i = history.length - 1; i >= 0; i--) {
    const v = history[i].vehiculo;
    if (v) return { v, recibido: history[i].received_at };
  }
  return undefined;
}

export function DatosCan({ history, now }: { history: TelemetryEvent[]; now: number }) {
  const ultimo = ultimoVehiculo(history);
  if (!ultimo) {
    return (
      <p className="text-sm text-muted">
        Esta unidad no está enviando datos del FMS Gateway. Se activan con <code className="text-xs">EDGE_FMS</code> en el Arduino.
      </p>
    );
  }
  const { v, recibido } = ultimo;
  const moviendo = (v.velocidad_kmh ?? 0) > 0;
  const motor = v.motor_rpm === undefined ? undefined : v.motor_rpm > 0;
  const puertasEnMovimiento = v.puertas_abiertas && moviendo;
  const serie = history
    .filter((t) => t.vehiculo?.velocidad_kmh !== undefined || t.vehiculo?.motor_rpm !== undefined)
    .map((t) => ({ ts: Date.parse(t.received_at), v: t.vehiculo?.velocidad_kmh, rpm: t.vehiculo?.motor_rpm }));

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Tile
          label="Velocidad"
          valor={v.velocidad_kmh === undefined ? "—" : n0.format(v.velocidad_kmh)}
          unidad="km/h"
          nota={v.velocidad_kmh === undefined ? undefined : moviendo ? "en movimiento" : "detenido"}
        />
        <Tile
          label="Motor"
          valor={v.motor_rpm === undefined ? "—" : n0.format(v.motor_rpm)}
          unidad="rpm"
          nota={motor === undefined ? undefined : motor ? "encendido" : "apagado"}
        />
        <Tile
          label="Puertas de pasajeros"
          valor={v.puertas_abiertas === undefined ? "—" : v.puertas_abiertas ? "Abiertas" : "Cerradas"}
          tono={puertasEnMovimiento ? "warn" : v.puertas_abiertas ? "normal" : "muted"}
          nota={puertasEnMovimiento ? "¡abiertas en movimiento!" : undefined}
        />
        <Tile label="Temperatura exterior" valor={v.temp_exterior_c === undefined ? "—" : n1.format(v.temp_exterior_c)} unidad="°C" />
        <Tile label="Odómetro" valor={v.odometro_km === undefined ? "—" : n0.format(v.odometro_km)} unidad="km" />
        <Tile label="Horas de motor" valor={v.motor_horas === undefined ? "—" : n1.format(v.motor_horas)} unidad="h" />
      </div>

      {serie.length > 1 && (
        <div className="h-36 w-full" aria-label="Velocidad y régimen del motor en los últimos minutos" role="img">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={serie} margin={{ top: 6, right: 4, bottom: 0, left: -12 }}>
              <CartesianGrid stroke={C.line} vertical={false} />
              <XAxis dataKey="ts" type="number" scale="time" domain={["dataMin", "dataMax"]} tickFormatter={(t) => hora.format(t)} tick={AXIS} stroke={C.line} />
              <YAxis yAxisId="v" tick={AXIS} stroke={C.line} width={40} domain={[0, "auto"]} />
              <YAxis yAxisId="r" orientation="right" tick={AXIS} stroke={C.line} width={40} domain={[0, "auto"]} />
              <Tooltip
                contentStyle={TOOLTIP}
                labelFormatter={(t) => hora.format(Number(t))}
                formatter={(val, name) => (name === "v" ? [`${n0.format(Number(val))} km/h`, "Velocidad"] : [`${n0.format(Number(val))} rpm`, "Motor"])}
              />
              <Line yAxisId="v" dataKey="v" stroke={C.accent} strokeWidth={2} dot={false} isAnimationActive={false} />
              <Line yAxisId="r" dataKey="rpm" stroke={C.warn} strokeWidth={1.5} dot={false} strokeDasharray="4 3" isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}

      <p className="text-xs text-muted">
        FMS Gateway de Volvo · CAN en solo escucha · {formatRelativo(recibido, now)}. Línea continua: velocidad · punteada: rpm.
        {moviendo && " El nivel de agua no se evalúa mientras la unidad se mueve."}
      </p>
    </div>
  );
}
