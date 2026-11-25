import { useCallback, useEffect, useState } from "react";
import type { FallaFuncion, FallaResumen, Ingenieria, UsoUnidad } from "../types/telemetry";

const RECARGA_MS = 120_000;
export type HorasIng = 24 | 168;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown) => (typeof v === "string" ? v : null);
const lista = <T,>(v: unknown, f: (x: Obj) => T | null): T[] =>
  Array.isArray(v) ? v.filter(isObj).map(f).filter((x): x is T => x !== null) : [];

/** Validación de la respuesta (no se confía ciegamente en el JSON del servidor). */
function parse(v: unknown): Ingenieria | null {
  if (!isObj(v) || !str(v.desde) || !str(v.hasta) || num(v.bucket_s) === null || num(v.tanque_l) === null) return null;
  const unidades = lista<UsoUnidad>(v.unidades, (u) =>
    str(u.bus_id) && num(u.aperturas) !== null && num(u.agua_l) !== null && num(u.recargas) !== null && num(u.fallas) !== null
      ? { bus_id: u.bus_id as string, aperturas: u.aperturas as number, agua_l: u.agua_l as number, recargas: u.recargas as number,
          km: num(u.km), horas_motor: num(u.horas_motor), fallas: u.fallas as number }
      : null,
  );
  const fallas = lista<FallaResumen>(v.fallas, (f) =>
    [f.bus_id, f.sensor, f.nombre, f.modelo, f.tipo, f.como, f.ultima, f.causa].every((x) => str(x) !== null) &&
    num(f.veces) !== null && num(f.cada_horas) !== null && num(f.duracion_s) !== null
      ? (f as unknown as FallaResumen)
      : null,
  );
  const funcion = lista<FallaFuncion>(v.funcion, (f) =>
    str(f.bus_id) && str(f.tipo) && str(f.como) && num(f.veces) !== null && num(f.cada_horas) !== null ? (f as unknown as FallaFuncion) : null,
  );
  const serie = lista(v.serie, (p) =>
    str(p.t) && num(p.aperturas) !== null && num(p.agua_l) !== null ? { t: p.t as string, aperturas: p.aperturas as number, agua_l: p.agua_l as number } : null,
  );
  return { desde: v.desde as string, hasta: v.hasta as string, bucket_s: v.bucket_s as number, tanque_l: v.tanque_l as number,
           unidades, serie, fallas, funcion };
}

/** Ejemplo para el modo demo sin backend. */
function demo(buses: string[], horas: HorasIng): Ingenieria {
  const ahora = Date.now();
  const paso = horas === 24 ? 3_600_000 : 86_400_000;
  const n = horas === 24 ? 24 : 7;
  const k = horas === 24 ? 1 : 24;
  const serie = Array.from({ length: n }, (_, i) => {
    const t = ahora - (n - i) * paso;
    const h = new Date(t).getHours();
    const actividad = horas === 24 ? (h >= 6 && h <= 22 ? 1 : 0.2) : 1;
    return { t: new Date(t).toISOString(), aperturas: Math.round(3 * k * actividad * buses.length), agua_l: Math.round(11 * k * actividad * buses.length) };
  });
  const veces = (base: number) => Math.max(1, Math.round((base * horas) / 24));
  const fallas: FallaResumen[] = buses.slice(0, 3).flatMap((b, i) => [
    { bus_id: b, sensor: "ac_temp_c", nombre: "Temperatura del A/C", modelo: "DS18B20", tipo: "reinicio", como: "Lectura de reinicio (85 °C)",
      veces: veces(9 - 3 * i), cada_horas: horas / veces(9 - 3 * i), duracion_s: 0, ultima: new Date(ahora - 40 * 60_000).toISOString(),
      causa: "El DS18B20 se reinició: alimentación inestable o cable largo sin resistencia" },
    { bus_id: b, sensor: "wc_nivel_pct", nombre: "Agua del sanitario", modelo: "HC-SR04", tipo: "pico", como: "Lectura falsa aislada",
      veces: veces(11 - 2 * i), cada_horas: horas / veces(11 - 2 * i), duracion_s: 0, ultima: new Date(ahora - 15 * 60_000).toISOString(),
      causa: "Eco falso del ultrasónico: salpicadura, espuma o condensación en el sensor" },
  ]);
  return {
    desde: new Date(ahora - horas * 3_600_000).toISOString(), hasta: new Date(ahora).toISOString(), bucket_s: paso / 1000, tanque_l: 200,
    unidades: buses.map((b, i) => ({ bus_id: b, aperturas: Math.round((68 - 9 * i) * horas / 24), agua_l: Math.round((259 - 31 * i) * horas / 24),
      recargas: Math.max(1, Math.round(horas / 24)), km: Math.round((840 - 90 * i) * horas / 24), horas_motor: Math.round(horas * 0.9), fallas: 20 })),
    serie,
    fallas: fallas.sort((a, b) => b.veces - a.veces),
    funcion: buses.slice(0, 2).map((b, i) => ({ bus_id: b, tipo: "ac_temp_alta", como: "A/C por encima del rango", veces: veces(7 - 3 * i), cada_horas: horas / veces(7 - 3 * i) })),
  };
}

/** Datos de la vista Ingeniería del periodo. Solo consulta si el panel está visible (`activo`). */
export function useIngenieria(remoto: boolean, activo: boolean, horas: HorasIng, buses: string[]) {
  const [data, setData] = useState<Ingenieria | null>(null);
  const [error, setError] = useState<string>();
  const [cargando, setCargando] = useState(true);
  const clave = buses.join(",");

  const cargar = useCallback(async () => {
    if (!remoto) {
      setData(demo(clave ? clave.split(",") : [], horas));
      setCargando(false);
      return;
    }
    setCargando(true);
    try {
      const r = await fetch(`/api/ingenieria?horas=${horas}`, { cache: "no-store" });
      if (!r.ok) {
        const d = await r.json().catch(() => null);
        throw new Error(typeof d?.detail === "string" ? d.detail : `Error ${r.status}`);
      }
      const d = parse(await r.json());
      if (!d) throw new Error("Respuesta inválida del servidor");
      setData(d);
      setError(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo cargar la vista de Ingeniería");
    } finally {
      setCargando(false);
    }
  }, [remoto, horas, clave]);

  useEffect(() => {
    if (!activo) return;
    void cargar();
    const id = window.setInterval(() => void cargar(), RECARGA_MS);
    return () => window.clearInterval(id);
  }, [activo, cargar]);

  return { data, error, cargando };
}

export type IngenieriaApi = ReturnType<typeof useIngenieria>;
