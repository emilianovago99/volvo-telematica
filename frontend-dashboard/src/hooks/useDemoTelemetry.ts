import { useEffect, useState } from "react";
import type { SensorKey } from "../lib/sensors";
import type { AlertEvent, SecurityEvent, Sensores, TelemetryEvent } from "../types/telemetry";
import type { ConnectionState } from "./useLiveTelemetry";
import { DEMO_EMPRESAS } from "./useSession";

// Datos simulados SOLO para desarrollo de UI sin backend: `npm run dev` y abrir /?demo
// Misma forma de retorno que useLiveTelemetry.
//
// Flota de ejemplo con configuraciones distintas de sensores (ver docs/sensores-configurables.md):
interface DemoBus {
  id: string;
  sensores: SensorKey[]; // sensores instalados en esa unidad
  acBase: number; // temperatura alrededor de la cual oscila el A/C
  silencioTras?: number; // deja de transmitir tras N ciclos (simula pérdida de conexión)
}

const TODOS: SensorKey[] = ["ac_temp_c", "wc_nivel_pct", "wc_puerta_abierta", "luz_interior_lux"];
const SIN_WC: SensorKey[] = ["ac_temp_c", "luz_interior_lux"];

const CONFIG: Record<string, Omit<DemoBus, "id">> = {
  "VOLVO-9800-01": { sensores: TODOS, acBase: 22 }, // foráneo con sanitario
  "VOLVO-9800-02": { sensores: TODOS, acBase: 23 },
  "VOLVO-9800-03": { sensores: SIN_WC, acBase: 21 }, // urbano: sin sanitario
  "VOLVO-9700-04": { sensores: TODOS, acBase: 29.5 }, // A/C con falla: sobre el rango
  "VOLVO-7900-05": { sensores: ["luz_interior_lux"], acBase: 22, silencioTras: 12 }, // solo luz; se desconecta
  // VOLVO-9800-06 no tiene configuración: asignada pero nunca envía datos (instalación pendiente).
};

/** Unidades de las empresas demo (useSession.ts) que transmiten, con su configuración. */
export const DEMO_FLEET: DemoBus[] = DEMO_EMPRESAS.flatMap((e) => e.buses)
  .filter((id) => id in CONFIG)
  .map((id) => ({ id, ...CONFIG[id] }));

const MAX = 600;
const ATAQUES = ["firma_invalida", "replay_seq", "fuera_de_ventana", "replay_nonce"];

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const walk = (v: number, step: number, lo: number, hi: number) => clamp(v + (Math.random() - 0.5) * step, lo, hi);

interface Estado {
  ac: number;
  nivel: number;
  puerta: boolean;
  lux: number;
}

export function useDemoTelemetry() {
  const [telemetry, setTelemetry] = useState<TelemetryEvent[]>([]);
  const [alerts, setAlerts] = useState<AlertEvent[]>([]);
  const [securityEvents, setSecurityEvents] = useState<SecurityEvent[]>([]);
  const [accepted, setAccepted] = useState(0);

  useEffect(() => {
    let ciclo = 0;
    const seq: Record<string, number> = {};
    const st: Record<string, Estado> = Object.fromEntries(
      DEMO_FLEET.map((b) => [b.id, { ac: b.acBase, nivel: 40 + Math.random() * 50, puerta: false, lux: 320 }]),
    );

    const tick = () => {
      ciclo++;
      const now = new Date().toISOString();
      const batch: TelemetryEvent[] = [];

      for (const bus of DEMO_FLEET) {
        if (bus.silencioTras !== undefined && ciclo > bus.silencioTras) continue;
        const p = st[bus.id];
        p.ac = walk(p.ac, 1.0, bus.acBase - 3, bus.acBase + 3);
        p.nivel = clamp(p.nivel - Math.random() * 0.5, 5, 100);
        if (Math.random() < 0.08) p.puerta = !p.puerta;
        p.lux = walk(p.lux, 40, 20, 600);

        // Solo se incluyen los sensores instalados en esa unidad.
        const sensores: Sensores = {};
        if (bus.sensores.includes("ac_temp_c")) sensores.ac_temp_c = Number(p.ac.toFixed(1));
        if (bus.sensores.includes("wc_nivel_pct")) sensores.wc_nivel_pct = Number(p.nivel.toFixed(1));
        if (bus.sensores.includes("wc_puerta_abierta")) sensores.wc_puerta_abierta = p.puerta;
        if (bus.sensores.includes("luz_interior_lux")) sensores.luz_interior_lux = Math.round(p.lux);

        seq[bus.id] = (seq[bus.id] ?? 0) + 1;
        batch.push({ bus_id: bus.id, seq: seq[bus.id], timestamp: now, received_at: now, sensores });
      }

      setTelemetry((prev) => [...prev, ...batch].slice(-MAX));
      setAccepted((n) => n + batch.length);

      const hot = batch.find((t) => (t.sensores.ac_temp_c ?? 0) > 28);
      if (hot && Math.random() < 0.25) {
        setAlerts((prev) =>
          [
            {
              bus_id: hot.bus_id,
              seq: hot.seq,
              tipo: "ac_temp_alta",
              severidad: "advertencia" as const,
              mensaje: "Temperatura de cabina sobre el rango",
              valor: hot.sensores.ac_temp_c ?? null,
              creada_en: now,
            },
            ...prev,
          ].slice(0, MAX),
        );
      }
      if (Math.random() < 0.05) {
        const tipo = ATAQUES[Math.floor(Math.random() * ATAQUES.length)];
        const victima = DEMO_FLEET[Math.floor(Math.random() * DEMO_FLEET.length)].id;
        setSecurityEvents((prev) =>
          [
            {
              tipo,
              severidad: tipo === "firma_invalida" ? ("critica" as const) : ("advertencia" as const),
              bus_id: victima,
              topico: `volvo/buses/${victima}/telemetry`,
              ocurrido_en: now,
              detalle: { seq: seq[victima] ?? 0, origen: "simulador" },
            },
            ...prev,
          ].slice(0, MAX),
        );
      }
    };

    tick();
    const id = window.setInterval(tick, 2000);
    return () => window.clearInterval(id);
  }, []);

  const state: ConnectionState = "en_linea";
  return { state, telemetry, alerts, securityEvents, accepted, latest: telemetry.at(-1) };
}
