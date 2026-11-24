// Presentación de empresas: nombre visible, abreviatura y color de identificación (COMPARTIDOS: los edita un
// técnico en el servidor, telematica.empresas_perfil) y "fijada al inicio" (PERSONAL, en este navegador).
//
// Las empresas oficiales (id, nombre, unidades) vienen de backend-api/config/assignments.json. En modo demo
// (sin backend) todo se guarda en el navegador.
import { useCallback, useMemo, useState } from "react";
import type { Empresa } from "../hooks/useSession";
import type { EmpresaPerfil } from "../types/telemetry";

/**
 * Colores de identidad: paleta categórica validada (orden fijo; ΔE ≥ 8 entre vecinos con daltonismo).
 * Se excluyen el rojo y el verde, reservados para los estados (crítica / normal). El color siempre
 * acompaña al nombre: nunca identifica a una empresa por sí solo. Ids = backend (contracts.py).
 */
export const COLORES_EMPRESA: { id: string; hex: string; nombre: string }[] = [
  { id: "azul", hex: "#2a78d6", nombre: "Azul" },
  { id: "naranja", hex: "#eb6834", nombre: "Naranja" },
  { id: "aqua", hex: "#1baf7a", nombre: "Aqua" },
  { id: "amarillo", hex: "#eda100", nombre: "Amarillo" },
  { id: "magenta", hex: "#e87ba4", nombre: "Magenta" },
  { id: "violeta", hex: "#6250d6", nombre: "Violeta" },
];

export interface CambioEmpresa {
  /** null = volver al valor por defecto. */
  nombre?: string | null;
  abrev?: string | null;
  color?: string | null;
}

export interface EmpresaVista extends Empresa {
  /** Nombre del backend (assignments.json). */
  nombreOriginal: string;
  abrev: string;
  color: string; // hex
  colorId: string;
  fijada: boolean;
  /** Tiene nombre, abreviatura o color distintos de los por defecto. */
  personalizada: boolean;
  actualizadoPor: string | null;
  actualizadoEn: string | null;
}

export const MAX_NOMBRE = 40;
export const MAX_ABREV = 4;

/** "Tec Laguna" → "TL"; "Omnibus" → "OMN". */
export function abrevPorDefecto(nombre: string): string {
  const palabras = nombre.trim().split(/\s+/).filter(Boolean);
  if (palabras.length === 0) return "?";
  if (palabras.length === 1) return palabras[0].slice(0, 3).toUpperCase();
  return palabras.slice(0, 3).map((p) => p[0]).join("").toUpperCase();
}

const limpiar = (s: string | null | undefined, max: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, max);

// ---------------------------------------------------------------- Almacenamiento local

interface Local {
  fijadas: string[];
  /** Solo en modo demo (sin servidor). */
  perfiles: Record<string, EmpresaPerfil>;
}

function leerLocal(usuario: string): Local {
  try {
    const raw = JSON.parse(localStorage.getItem(`volvo.empresas.v2.${usuario}`) ?? "{}");
    return {
      fijadas: Array.isArray(raw.fijadas) ? raw.fijadas.filter((x: unknown) => typeof x === "string") : [],
      perfiles: typeof raw.perfiles === "object" && raw.perfiles !== null ? raw.perfiles : {},
    };
  } catch {
    return { fijadas: [], perfiles: {} };
  }
}

function escribirLocal(usuario: string, v: Local) {
  try {
    localStorage.setItem(`volvo.empresas.v2.${usuario}`, JSON.stringify(v));
  } catch {
    /* sin almacenamiento: dura hasta recargar */
  }
}

async function patchEmpresa(id: string, cambio: CambioEmpresa): Promise<EmpresaPerfil> {
  const r = await fetch(`/api/empresas/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(cambio),
  });
  if (!r.ok) {
    const detalle = await r.json().catch(() => null);
    const msg = typeof detalle?.detail === "string" ? detalle.detail : `Error ${r.status}`;
    throw new Error(r.status === 422 && typeof detalle?.detail !== "string" ? "Datos no válidos" : msg);
  }
  return r.json();
}

/**
 * Empresas con su presentación aplicada; las fijadas primero, el resto en el orden del backend.
 * `remoto`: perfiles del servidor (useLiveTelemetry) y cómo aplicar uno recién guardado.
 */
export function useEmpresas(
  usuario: string,
  empresas: Empresa[],
  opciones: { puedeEditar: boolean; remoto?: { perfiles: Record<string, EmpresaPerfil>; aplicar: (p: EmpresaPerfil) => void } },
) {
  const [local, setLocal] = useState(() => leerLocal(usuario));
  const guardarLocal = useCallback(
    (v: Local) => {
      setLocal(v);
      escribirLocal(usuario, v);
    },
    [usuario],
  );
  const perfiles = opciones.remoto?.perfiles ?? local.perfiles;

  const vista: EmpresaVista[] = useMemo(() => {
    const lista = empresas.map((e, i) => {
      const p = perfiles[e.id];
      const color = COLORES_EMPRESA.find((c) => c.id === p?.color) ?? COLORES_EMPRESA[i % COLORES_EMPRESA.length];
      const nombre = p?.nombre || e.nombre;
      return {
        ...e,
        nombre,
        nombreOriginal: e.nombre,
        abrev: p?.abrev || abrevPorDefecto(nombre),
        color: color.hex,
        colorId: color.id,
        fijada: local.fijadas.includes(e.id),
        personalizada: !!(p?.nombre || p?.abrev || p?.color),
        actualizadoPor: p?.actualizado_por ?? null,
        actualizadoEn: p?.actualizado_en ?? null,
      };
    });
    return [...lista.filter((e) => e.fijada), ...lista.filter((e) => !e.fijada)];
  }, [empresas, perfiles, local.fijadas]);

  /** Guarda nombre, abreviatura y color (para todos si hay servidor). Lanza Error con el motivo si falla. */
  const editar = async (id: string, cambio: CambioEmpresa) => {
    const limpio: CambioEmpresa = {};
    if (cambio.nombre !== undefined) limpio.nombre = limpiar(cambio.nombre, MAX_NOMBRE) || null;
    if (cambio.abrev !== undefined) limpio.abrev = limpiar(cambio.abrev, MAX_ABREV).toUpperCase() || null;
    if (cambio.color !== undefined) limpio.color = cambio.color;
    if (opciones.remoto) {
      opciones.remoto.aplicar(await patchEmpresa(id, limpio));
      return;
    }
    const previo = local.perfiles[id] ?? { id, nombre: null, abrev: null, color: null, actualizado_en: null, actualizado_por: null };
    guardarLocal({
      ...local,
      perfiles: { ...local.perfiles, [id]: { ...previo, ...limpio, actualizado_en: new Date().toISOString(), actualizado_por: usuario } },
    });
  };

  return {
    empresas: vista,
    /** Solo técnicos cambian la presentación compartida (en modo demo, cualquiera, en su navegador). */
    puedeEditar: opciones.puedeEditar,
    compartido: !!opciones.remoto,
    editar,
    restablecer: (id: string) => editar(id, { nombre: null, abrev: null, color: null }),
    fijar: (id: string, on: boolean) =>
      guardarLocal({ ...local, fijadas: on ? [...new Set([...local.fijadas, id])] : local.fijadas.filter((x) => x !== id) }),
  };
}

export type EmpresasApi = ReturnType<typeof useEmpresas>;
