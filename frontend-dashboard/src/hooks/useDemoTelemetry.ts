import { useEffect, useState } from "react";
import type { AlertEvent, SecurityEvent, TelemetryEvent } from "../types/telemetry";
import type { ConnectionState } from "./useLiveTelemetry";
import { DEMO_EMPRESAS } from "./useSession";

// Datos simulados SOLO para desarrollo de UI sin backend: `npm run dev` y abrir /?demo
// Misma forma de retorno que useLiveTelemetry.

const BUSES = DEMO_EMPRESAS.flatMap((e) => e.buses); // mismas unidades que backend-api/config/assignments.json
const MAX = 300;
const ATAQUES = ["firma_invalida", "replay_seq", "fuera_de_ventana", "replay_nonce"];

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const walk = (v: number, step: number, lo: number, hi: number) => clamp(v + (Math.random() - 0.5) * step, lo, hi);

export function useDemoTelemetry() {
  const [telemetry, setTelemetry] = useState<TelemetryEvent[]>([]);
  const [alerts, setAlerts] = useState<AlertEvent[]>([]);
  const [securityEvents, setSecurityEvents] = useState<SecurityEvent[]>([]);
  const [accepted, setAccepted] = useState(0);

  useEffect(() => {
    const seq: Record<string, number> = {};
    const s = Object.fromEntries(
      BUSES.map((b) => [b, { ac_temp_c: 22, wc_nivel_pct: 60, wc_puerta_abierta: false, luz_interior_lux: 320 }]),
    );

    const tick = () => {
      const now = new Date().toISOString();
      const batch: TelemetryEvent[] = BUSES.map((bus_id) => {
        const p = s[bus_id];
        p.ac_temp_c = walk(p.ac_temp_c, 1.2, 14, 31);
        p.wc_nivel_pct = clamp(p.wc_nivel_pct - Math.random() * 0.4, 5, 100);
        if (Math.random() < 0.08) p.wc_puerta_abierta = !p.wc_puerta_abierta;
        p.luz_interior_lux = walk(p.luz_interior_lux, 40, 20, 600);
        seq[bus_id] = (seq[bus_id] ?? 0) + 1;
        return { bus_id, seq: seq[bus_id], timestamp: now, received_at: now, sensores: { ...p } };
      });
      setTelemetry((prev) => [...prev, ...batch].slice(-MAX));
      setAccepted((n) => n + batch.length);

      const hot = batch.find((t) => t.sensores.ac_temp_c > 28);
      if (hot && Math.random() < 0.3) {
        setAlerts((prev) =>
          [
            {
              bus_id: hot.bus_id,
              seq: hot.seq,
              tipo: "ac_temp_alta",
              severidad: "advertencia" as const,
              mensaje: "Temperatura de cabina sobre el rango",
              valor: Number(hot.sensores.ac_temp_c.toFixed(1)),
              creada_en: now,
            },
            ...prev,
          ].slice(0, MAX),
        );
      }
      if (Math.random() < 0.06) {
        const tipo = ATAQUES[Math.floor(Math.random() * ATAQUES.length)];
        setSecurityEvents((prev) =>
          [
            {
              tipo,
              severidad: tipo === "firma_invalida" ? ("critica" as const) : ("advertencia" as const),
              bus_id: BUSES[0],
              topico: `volvo/buses/${BUSES[0]}/telemetry`,
              ocurrido_en: now,
              detalle: { seq: seq[BUSES[0]], origen: "simulador" },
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
