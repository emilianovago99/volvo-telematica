import { useCallback, useEffect, useState } from "react";
import { parseList, parseVidaUtil } from "../lib/validate";
import type { VidaUtil } from "../types/telemetry";

const RECARGA_MS = 60_000;

/** Catálogo del equipo (mismo que backend-api/app/vida_util.py). */
const CATALOGO = [
  { sensor: "ac_temp_c", nombre: "Temperatura del A/C", modelo: "DS18B20", unidad: "horas", vida_nominal: 25_000, ritmo: 24 },
  { sensor: "wc_nivel_pct", nombre: "Nivel del sanitario", modelo: "HC-SR04", unidad: "lecturas", vida_nominal: 1_000_000, ritmo: 17_280 },
  { sensor: "wc_puerta_abierta", nombre: "Puerta del sanitario", modelo: "HW-201", unidad: "ciclos", vida_nominal: 300_000, ritmo: 420 },
] as const;
// Uso previo ilustrativo por unidad (igual que database/migrations/004_vida_util_demo.sql).
const USO_DEMO = [
  [14_200, 548_000, 251_400],
  [22_650, 312_000, 96_000],
  [6_100, 861_000, 187_500],
];

function estado(pct: number): VidaUtil["estado"] {
  return pct >= 90 ? "rojo" : pct >= 80 ? "ambar" : "verde";
}

/** Datos de ejemplo para el modo demo (sin backend). */
function demo(buses: string[], reemplazados: Set<string>): VidaUtil[] {
  const ahora = Date.now();
  return buses.flatMap((bus, i) =>
    CATALOGO.map((c, j) => {
      const uso = reemplazados.has(`${bus}|${c.sensor}`) ? 0 : USO_DEMO[i % USO_DEMO.length][j];
      const pct = Math.round((1000 * uso) / c.vida_nominal) / 10;
      const dias = (c.vida_nominal - uso) / c.ritmo;
      return {
        id: i * 10 + j, bus_id: bus, sensor: c.sensor, nombre: c.nombre, modelo: c.modelo, unidad: c.unidad,
        vida_nominal: c.vida_nominal, uso, pct, estado: estado(pct), ritmo_dia: c.ritmo, dias_restantes: Math.round(dias * 10) / 10,
        fecha_estimada: new Date(ahora + dias * 86_400_000).toISOString().slice(0, 10), instalado_en: new Date(ahora).toISOString(),
      };
    }),
  );
}

/**
 * Vida útil de los sensores de las unidades visibles. Solo consulta si algún panel que la usa está visible
 * (`activo`); se recarga cada minuto y cuando llega un aviso de vida útil en vivo (`aviso`).
 */
export function useVidaUtil(remoto: boolean, activo: boolean, aviso: string | undefined, buses: string[]) {
  const [datos, setDatos] = useState<VidaUtil[]>([]);
  const [error, setError] = useState<string>();
  const [cargando, setCargando] = useState(true);
  const [reemplazados, setReemplazados] = useState(() => new Set<string>());
  const clave = buses.join(",");

  const cargar = useCallback(async () => {
    if (!remoto) {
      setDatos(demo(clave ? clave.split(",") : [], reemplazados));
      setCargando(false);
      return;
    }
    try {
      const r = await fetch("/api/vida-util", { cache: "no-store" });
      if (!r.ok) {
        const d = await r.json().catch(() => null);
        throw new Error(typeof d?.detail === "string" ? d.detail : `Error ${r.status}`);
      }
      setDatos(parseList(await r.json(), parseVidaUtil));
      setError(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo cargar la vida útil");
    } finally {
      setCargando(false);
    }
  }, [remoto, clave, reemplazados]);

  useEffect(() => {
    if (!activo) return;
    void cargar();
    const id = window.setInterval(() => void cargar(), RECARGA_MS);
    return () => window.clearInterval(id);
  }, [activo, cargar, aviso]);

  /** Registra que se cambió el sensor: el contador vuelve a 0. Lanza Error con el motivo si falla. */
  const reemplazar = async (bus: string, sensor: string) => {
    if (!remoto) {
      setReemplazados((s) => new Set(s).add(`${bus}|${sensor}`));
      return;
    }
    const r = await fetch(`/api/vida-util/${encodeURIComponent(bus)}/${encodeURIComponent(sensor)}/reemplazo`, { method: "POST" });
    if (!r.ok) {
      const d = await r.json().catch(() => null);
      throw new Error(typeof d?.detail === "string" ? d.detail : `Error ${r.status}`);
    }
    await cargar();
  };

  return { datos, error, cargando, reemplazar };
}

export type VidaUtilApi = ReturnType<typeof useVidaUtil>;
