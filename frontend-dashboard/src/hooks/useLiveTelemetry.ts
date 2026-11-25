import { useEffect, useRef, useState } from "react";
import { parseAlert, parseEmpresaPerfil, parseEstiloGuardado, parseEnvelope, parseList, parseSecurityEvent, parseTelemetry } from "../lib/validate";
import type { AlertEvent, EmpresaPerfil, EstiloBus, SecurityEvent, TelemetryEvent } from "../types/telemetry";
import type { EstilosFlota } from "../lib/flota";
import type { User } from "./useSession";

/** Lecturas en memoria (todas las unidades). 30 min a una lectura cada 5 s = 360 por unidad. */
const MAX_HISTORY = 4000;
const MAX_EVENTS = 300;
/** Alertas de 7 días (filtros de periodo y gráficas semanales). */
const MAX_ALERTS = 1000;
const HISTORIAL_MIN = 30;
/** Cada cuánto se vuelven a pedir los conteos y la bitácora de seguridad (técnico). */
const REFRESCO_SEGURIDAD_MS = 30_000;

export type ConnectionState = "conectando" | "en_linea" | "desconectado";

const keyT = (t: TelemetryEvent) => `${t.bus_id}#${t.seq}`;
const keyA = (a: AlertEvent) => `${a.bus_id}#${a.seq}#${a.tipo}`;
const keyS = (e: SecurityEvent) => `${e.ocurrido_en}#${e.tipo}#${e.bus_id ?? ""}`;

/** Une dos listas sin duplicados, ordenadas por fecha (asc o desc) y acotadas. */
function merge<T>(a: T[], b: T[], key: (x: T) => string, fecha: (x: T) => string, desc: boolean, max: number): T[] {
  const map = new Map<string, T>();
  for (const x of [...a, ...b]) map.set(key(x), x);
  const out = [...map.values()].sort((x, y) => Date.parse(fecha(x)) - Date.parse(fecha(y)));
  if (desc) out.reverse();
  return desc ? out.slice(0, max) : out.slice(-max);
}

async function getJson(url: string): Promise<unknown> {
  const r = await fetch(url, { cache: "no-store" });
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.json();
}

/**
 * Telemetría de las unidades visibles: historial inicial por REST (/api, últimos 30 min, alertas de 24 h y,
 * para técnicos, la bitácora de ciberseguridad) + eventos en vivo por /ws/live con reconexión exponencial.
 * Al reconectar se vuelve a pedir el historial para cubrir lo que llegó mientras no había conexión.
 */
export function useLiveTelemetry(user?: User) {
  const [state, setState] = useState<ConnectionState>("conectando");
  const [telemetry, setTelemetry] = useState<TelemetryEvent[]>([]);
  const [alerts, setAlerts] = useState<AlertEvent[]>([]);
  const [securityEvents, setSecurityEvents] = useState<SecurityEvent[]>([]);
  /** Mensajes aceptados / bloqueados por el servidor (24 h según la BD + los que llegan en vivo). */
  const [accepted, setAccepted] = useState(0);
  const [blocked, setBlocked] = useState<number>();
  /** Modelo de cada unidad según telematica.buses (null si aún no está registrada). */
  const [modelos, setModelos] = useState<Record<string, string | null>>({});
  /** Presentación compartida de cada empresa (nombre visible, abreviatura, color); se actualiza en vivo. */
  const [perfiles, setPerfiles] = useState<Record<string, EmpresaPerfil>>({});
  /** Estilos visuales guardados (empresa y unidad); se actualizan en vivo. */
  const [estilos, setEstilos] = useState<EstilosFlota>({ empresas: {}, buses: {} });
  const retry = useRef(0);

  const buses = user?.buses.join(",") ?? "";
  const tecnico = user?.role === "tecnico";

  useEffect(() => {
    let ws: WebSocket | null = null;
    let timer: number | undefined;
    let closed = false;
    const ids = buses ? buses.split(",") : [];

    const cargarSeguridad = () =>
      getJson("/api/security-events?horas=24").then((v) => {
        if (closed || typeof v !== "object" || v === null) return;
        const body = v as { aceptados?: unknown; bloqueados?: unknown; eventos?: unknown };
        setSecurityEvents((p) => merge(p, parseList(body.eventos, parseSecurityEvent), keyS, (e) => e.ocurrido_en, true, MAX_EVENTS));
        if (typeof body.aceptados === "number") setAccepted(body.aceptados);
        if (typeof body.bloqueados === "number") setBlocked(body.bloqueados);
      });

    const cargarHistorial = async () => {
      const desde = new Date(Date.now() - HISTORIAL_MIN * 60_000).toISOString();
      const tareas: Promise<void>[] = [
        getJson("/api/buses").then((v) => {
          if (closed || !Array.isArray(v)) return;
          const m: Record<string, string | null> = {};
          for (const b of v) if (b && typeof b.bus_id === "string") m[b.bus_id] = typeof b.modelo === "string" ? b.modelo : null;
          setModelos(m);
        }),
        getJson("/api/estilos").then((v) => {
          if (closed || typeof v !== "object" || v === null) return;
          const leer = (m: unknown) =>
            Object.fromEntries(
              Object.entries(typeof m === "object" && m !== null ? m : {})
                .map(([k, g]) => [k, parseEstiloGuardado(g)] as const)
                .filter((x): x is [string, NonNullable<ReturnType<typeof parseEstiloGuardado>>] => x[1] !== null),
            );
          const body = v as { empresas?: unknown; buses?: unknown };
          setEstilos({ empresas: leer(body.empresas), buses: leer(body.buses) });
        }),
        getJson("/api/empresas").then((v) => {
          if (closed) return;
          setPerfiles(Object.fromEntries(parseList(v, parseEmpresaPerfil).map((p) => [p.id, p])));
        }),
        getJson("/api/alerts?horas=168&limite=1000").then((v) => {
          if (closed) return;
          setAlerts((p) => merge(p, parseList(v, parseAlert), keyA, (a) => a.creada_en, true, MAX_ALERTS));
        }),
        ...ids.map((id) =>
          getJson(`/api/buses/${encodeURIComponent(id)}/telemetry?desde=${encodeURIComponent(desde)}&limite=2000`).then((v) => {
            if (closed) return;
            setTelemetry((p) => merge(p, parseList(v, parseTelemetry), keyT, (t) => t.timestamp, false, MAX_HISTORY));
          }),
        ),
      ];
      if (tecnico) tareas.push(cargarSeguridad());
      // Un endpoint que falle (p. ej. BD reiniciando) no impide ver los datos en vivo.
      await Promise.allSettled(tareas);
    };

    const connect = () => {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      ws = new WebSocket(`${proto}://${location.host}/ws/live`);
      ws.onopen = () => {
        retry.current = 0;
        setState("en_linea");
        void cargarHistorial();
      };
      ws.onmessage = (ev) => {
        const msg = parseEnvelope(ev.data);
        if (!msg) return;
        if (msg.type === "telemetry") {
          setTelemetry((p) => merge(p, [msg.data], keyT, (t) => t.timestamp, false, MAX_HISTORY));
          setAccepted((n) => n + 1);
        }
        if (msg.type === "alert") setAlerts((p) => merge(p, [msg.data], keyA, (a) => a.creada_en, true, MAX_ALERTS));
        if (msg.type === "empresa") setPerfiles((p) => ({ ...p, [msg.data.id]: msg.data }));
        if (msg.type === "estilo") {
          const { ambito, ref, ...guardado } = msg.data;
          setEstilos((e) => ({
            ...e,
            [ambito === "empresa" ? "empresas" : "buses"]: { ...e[ambito === "empresa" ? "empresas" : "buses"], [ref]: guardado },
          }));
        }
        if (msg.type === "security_event") {
          setSecurityEvents((p) => merge(p, [msg.data], keyS, (e) => e.ocurrido_en, true, MAX_EVENTS));
          setBlocked((n) => (n === undefined ? undefined : n + 1));
        }
      };
      ws.onclose = () => {
        setState("desconectado");
        if (closed) return;
        const delay = Math.min(30_000, 1000 * 2 ** retry.current++);
        timer = window.setTimeout(connect, delay);
      };
    };

    connect();
    // Los conteos de 24 h también cambian por mensajes que no llegan a este navegador (p. ej. lecturas de
    // unidades que el usuario no ve): se re-sincronizan periódicamente con el servidor.
    const refresco = tecnico
      ? window.setInterval(() => {
          if (ws?.readyState === WebSocket.OPEN) void cargarSeguridad().catch(() => {});
        }, REFRESCO_SEGURIDAD_MS)
      : undefined;
    return () => {
      closed = true;
      window.clearTimeout(timer);
      window.clearInterval(refresco);
      ws?.close();
    };
  }, [buses, tecnico]);

  return {
    state, telemetry, alerts, securityEvents, accepted, blocked, modelos, latest: telemetry.at(-1),
    perfiles,
    /** Aplica de inmediato el perfil devuelto por PATCH /api/empresas (el WebSocket lo confirma después). */
    setPerfil: (p: EmpresaPerfil) => setPerfiles((prev) => ({ ...prev, [p.id]: p })),
    remoto: true as boolean,
    estilos,
    /** Guarda un estilo para todos (null = volver a heredar). Lanza Error con el motivo si el servidor lo rechaza. */
    guardarEstilo: async (ambito: "empresa" | "bus", ref: string, estilo: EstiloBus | null) => {
      const r = await fetch(`/api/estilos/${ambito}/${encodeURIComponent(ref)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ estilo }),
      });
      if (!r.ok) {
        const d = await r.json().catch(() => null);
        throw new Error(typeof d?.detail === "string" ? d.detail : r.status === 422 ? "Datos no válidos" : `Error ${r.status}`);
      }
      const g = parseEstiloGuardado(await r.json());
      if (g) {
        setEstilos((e) => ({
          ...e,
          [ambito === "empresa" ? "empresas" : "buses"]: { ...e[ambito === "empresa" ? "empresas" : "buses"], [ref]: g },
        }));
      }
    },
  };
}
