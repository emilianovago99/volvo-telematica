import { useEffect, useRef, useState } from "react";
import type { AlertEvent, LiveEnvelope, SecurityEvent, TelemetryEvent } from "../types/telemetry";

const MAX_HISTORY = 300;

function parseEnvelope(raw: unknown): LiveEnvelope | null {
  if (typeof raw !== "string") return null;
  try {
    // TODO(frontend): validar forma del mensaje en tiempo de ejecución (no confiar ciegamente).
    return JSON.parse(raw) as LiveEnvelope;
  } catch {
    return null;
  }
}

export type ConnectionState = "conectando" | "en_linea" | "desconectado";

/** Suscripción a /ws/live con reconexión exponencial. ESQUELETO: el estado es solo en memoria. */
export function useLiveTelemetry() {
  const [state, setState] = useState<ConnectionState>("conectando");
  const [telemetry, setTelemetry] = useState<TelemetryEvent[]>([]);
  const [alerts, setAlerts] = useState<AlertEvent[]>([]);
  const [securityEvents, setSecurityEvents] = useState<SecurityEvent[]>([]);
  const [accepted, setAccepted] = useState(0); // total de la sesión (el historial está acotado a MAX_HISTORY)
  const retry = useRef(0);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let timer: number | undefined;
    let closed = false;

    const connect = () => {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      ws = new WebSocket(`${proto}://${location.host}/ws/live`);
      ws.onopen = () => {
        retry.current = 0;
        setState("en_linea");
      };
      ws.onmessage = (ev) => {
        const msg = parseEnvelope(ev.data);
        if (!msg) return;
        if (msg.type === "telemetry") {
          setTelemetry((p) => [...p, msg.data].slice(-MAX_HISTORY));
          setAccepted((n) => n + 1);
        }
        if (msg.type === "alert") setAlerts((p) => [msg.data, ...p].slice(0, MAX_HISTORY));
        if (msg.type === "security_event") setSecurityEvents((p) => [msg.data, ...p].slice(0, MAX_HISTORY));
      };
      ws.onclose = () => {
        setState("desconectado");
        if (closed) return;
        const delay = Math.min(30_000, 1000 * 2 ** retry.current++);
        timer = window.setTimeout(connect, delay);
      };
    };

    connect();
    return () => {
      closed = true;
      window.clearTimeout(timer);
      ws?.close();
    };
  }, []);

  return { state, telemetry, alerts, securityEvents, accepted, latest: telemetry.at(-1) };
}
