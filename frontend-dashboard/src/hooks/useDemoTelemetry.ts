import { useEffect, useState } from "react";
import { PROTOTIPO, SENSORS, type SensorKey } from "../lib/sensors";
import type { AlertEvent, EmpresaPerfil, SecurityEvent, Sensores, TelemetryEvent, Vehiculo } from "../types/telemetry";
import type { ConnectionState } from "./useLiveTelemetry";
import { DEMO_EMPRESAS, type User } from "./useSession";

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

const CATALOGO: SensorKey[] = SENSORS.map((m) => m.key);
const URBANO: SensorKey[] = ["ac_temp_c", "luz_interior_lux", "cabina_temp_c", "cabina_humedad_pct", "cabina_co2_ppm", "extintor_presion_ok", "salida_emergencia_abierta"];

const CONFIG: Record<string, Omit<DemoBus, "id">> = {
  "VOLVO-9800-01": { sensores: PROTOTIPO, acBase: 22 }, // el prototipo real: 3 sensores
  "VOLVO-9800-02": { sensores: CATALOGO, acBase: 23 }, // catálogo completo (10)
  "VOLVO-9800-03": { sensores: URBANO, acBase: 21 }, // sin sanitario, con sensores de cabina
  "VOLVO-9800-04": { sensores: PROTOTIPO, acBase: 29.5 }, // prototipo con A/C fallando
  "VOLVO-9800-05": { sensores: ["luz_interior_lux"], acBase: 22, silencioTras: 12 }, // solo luz; se desconecta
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
  cabina: number;
  humedad: number;
  co2: number;
  agua: number;
  extintor: boolean;
  salida: boolean;
}

// Misma firma que useLiveTelemetry (el usuario no se usa: la flota demo es fija).
export function useDemoTelemetry(_user?: User) {
  const [telemetry, setTelemetry] = useState<TelemetryEvent[]>([]);
  const [alerts, setAlerts] = useState<AlertEvent[]>([]);
  const [securityEvents, setSecurityEvents] = useState<SecurityEvent[]>([]);
  const [accepted, setAccepted] = useState(0);

  useEffect(() => {
    let ciclo = 0;
    const seq: Record<string, number> = {};
    const st: Record<string, Estado> = Object.fromEntries(
      DEMO_FLEET.map((b) => [
        b.id,
        {
          ac: b.acBase,
          nivel: 40 + Math.random() * 50,
          puerta: false,
          lux: 320,
          cabina: 24,
          humedad: 50,
          co2: 700,
          agua: 30 + Math.random() * 60,
          extintor: true,
          salida: false,
        },
      ]),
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
        p.cabina = walk(p.cabina, 0.6, 20, 31);
        p.humedad = walk(p.humedad, 3, 25, 75);
        p.co2 = walk(p.co2, 120, 450, 1600);
        p.agua = clamp(p.agua - Math.random() * 0.4, 5, 100);
        if (Math.random() < 0.01) p.extintor = !p.extintor;
        if (Math.random() < 0.02) p.salida = !p.salida;

        // Solo se incluyen los sensores instalados en esa unidad.
        const sensores: Sensores = {};
        if (bus.sensores.includes("ac_temp_c")) sensores.ac_temp_c = Number(p.ac.toFixed(1));
        if (bus.sensores.includes("wc_nivel_pct")) sensores.wc_nivel_pct = Number(p.nivel.toFixed(1));
        if (bus.sensores.includes("wc_puerta_abierta")) sensores.wc_puerta_abierta = p.puerta;
        if (bus.sensores.includes("luz_interior_lux")) sensores.luz_interior_lux = Math.round(p.lux);
        if (bus.sensores.includes("cabina_temp_c")) sensores.cabina_temp_c = Number(p.cabina.toFixed(1));
        if (bus.sensores.includes("cabina_humedad_pct")) sensores.cabina_humedad_pct = Math.round(p.humedad);
        if (bus.sensores.includes("cabina_co2_ppm")) sensores.cabina_co2_ppm = Math.round(p.co2);
        if (bus.sensores.includes("wc_agua_pct")) sensores.wc_agua_pct = Number(p.agua.toFixed(1));
        if (bus.sensores.includes("extintor_presion_ok")) sensores.extintor_presion_ok = p.extintor;
        if (bus.sensores.includes("salida_emergencia_abierta")) sensores.salida_emergencia_abierta = p.salida;

        seq[bus.id] = (seq[bus.id] ?? 0) + 1;
        batch.push({ bus_id: bus.id, seq: seq[bus.id], timestamp: now, received_at: now, sensores, vehiculo: fmsDemo(bus.id, Date.now()) });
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
  // Sin BD en modo demo: los bloqueados son los de la sesión y el modelo sale de lib/flota.ts.
  const blocked: number | undefined = undefined;
  const modelos: Record<string, string | null> = {};
  // Sin backend: la presentación de empresas se guarda en el navegador (lib/empresas.ts, modo local).
  const perfiles: Record<string, EmpresaPerfil> = {};
  return {
    state, telemetry, alerts, securityEvents, accepted, blocked, modelos, latest: telemetry.at(-1),
    perfiles,
    setPerfil: (_p: EmpresaPerfil) => {},
    remoto: false as boolean,
    estilosVersion: 0,
  };
}

/**
 * Datos del FMS Gateway simulados: mismo recorrido de 120 s que edge-device/volvo_edge/fms.py (parada con
 * puertas abiertas, arranque, crucero y frenado), desfasado por unidad.
 */
const fmsBase = new Map<string, number>();
export function fmsDemo(bus: string, ahora: number): Vehiculo {
  if (!fmsBase.has(bus)) fmsBase.set(bus, ahora - fmsBase.size * 37_000);
  const t = (ahora - (fmsBase.get(bus) ?? ahora)) / 1000;
  const c = t % 120;
  let v = 0;
  let rpm = 650;
  let puertas = false;
  if (c < 15) puertas = true;
  else if (c < 20) puertas = c < 17;
  else if (c < 40) [v, rpm] = [60 * ((c - 20) / 20), 900 + 800 * ((c - 20) / 20)];
  else if (c < 90) [v, rpm] = [60 + 3 * Math.sin(c / 4), 1500 + 60 * Math.sin(c / 3)];
  else if (c < 110) [v, rpm] = [60 * (1 - (c - 90) / 20), 1200 - 550 * ((c - 90) / 20)];
  const indice = [...bus].reduce((s, ch) => s + ch.charCodeAt(0), 0) % 7;
  return {
    velocidad_kmh: Math.round(v * 100) / 100,
    motor_rpm: Math.round(rpm * 10) / 10,
    puertas_abiertas: puertas,
    odometro_km: Math.round((184_250 + indice * 9_310 + (t * 40) / 3600) * 1000) / 1000,
    motor_horas: Math.round((12_345.6 + indice * 812 + t / 3600) * 100) / 100,
    temp_exterior_c: Math.round((24 + 4 * Math.sin((2 * Math.PI * t) / 600)) * 100) / 100,
  };
}
