import { useCallback, useEffect, useState } from "react";
import { ESTILOS_VACIOS } from "../lib/flota";
import { parseEstiloLib, parseEstilosDatos, parseList, parseVersionEstilo } from "../lib/validate";
import type { EstiloBus, EstiloLib, EstilosDatos, VersionEstilo } from "../types/telemetry";

type Ambito = "empresa" | "bus";

async function pedir(url: string, init?: RequestInit): Promise<unknown> {
  const r = await fetch(url, {
    cache: "no-store",
    ...init,
    headers: init?.body ? { "Content-Type": "application/json", ...init.headers } : init?.headers,
  });
  if (!r.ok) {
    const d = await r.json().catch(() => null);
    throw new Error(typeof d?.detail === "string" ? d.detail : r.status === 422 ? "Datos no válidos" : `Error ${r.status}`);
  }
  return r.status === 204 ? null : r.json();
}

/**
 * Biblioteca de estilos y asignaciones (GET /api/estilos). Se vuelve a cargar al recibir el aviso en vivo
 * (`version`) y después de cada cambio propio. En modo demo (`remoto = false`) todo vive en memoria.
 * Las funciones lanzan Error con el motivo si el servidor rechaza la operación.
 */
export function useEstilos(remoto: boolean, version: number, usuario: string) {
  const [datos, setDatos] = useState<EstilosDatos>(ESTILOS_VACIOS);
  const [error, setError] = useState<string>();

  const recargar = useCallback(async () => {
    if (!remoto) return;
    try {
      const d = parseEstilosDatos(await pedir("/api/estilos"));
      if (d) {
        setDatos(d);
        setError(undefined);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudieron cargar los estilos");
    }
  }, [remoto]);

  useEffect(() => {
    void recargar();
  }, [recargar, version]);

  // ---- Modo demo: mismas operaciones sobre el estado local.
  const local = (f: (d: EstilosDatos) => EstilosDatos) => setDatos((d) => f(d));
  const ahora = () => new Date().toISOString();
  const usos = (d: EstilosDatos, id: number) => [
    ...Object.entries(d.asignaciones.empresas).filter(([, v]) => v === id).map(([k]) => `empresa:${k}`),
    ...Object.entries(d.asignaciones.buses).filter(([, v]) => v === id).map(([k]) => `bus:${k}`),
  ];
  const conUsos = (d: EstilosDatos): EstilosDatos => ({ ...d, biblioteca: d.biblioteca.map((e) => ({ ...e, en_uso: usos(d, e.id) })) });

  const crear = async (nombre: string, estilo: EstiloBus, empresaId?: string | null): Promise<EstiloLib> => {
    if (remoto) {
      const e = parseEstiloLib(
        await pedir("/api/estilos/biblioteca", {
          method: "POST",
          body: JSON.stringify({ nombre, estilo, ...(empresaId !== undefined ? { empresa_id: empresaId } : {}) }),
        }),
      );
      await recargar();
      if (!e) throw new Error("Respuesta inválida del servidor");
      return e;
    }
    if (datos.biblioteca.some((e) => e.nombre.toLowerCase() === nombre.trim().toLowerCase())) {
      throw new Error(`Ya existe un estilo llamado «${nombre.trim()}»`);
    }
    const nuevo: EstiloLib = {
      id: Math.max(0, ...datos.biblioteca.map((e) => e.id)) + 1,
      nombre: nombre.trim(),
      empresa_id: empresaId ?? null,
      estilo,
      en_uso: [],
      gestionable: true,
      creado_por: usuario,
      actualizado_por: usuario,
      actualizado_en: ahora(),
    };
    local((d) => ({ ...d, biblioteca: [...d.biblioteca, nuevo] }));
    return nuevo;
  };

  const editar = async (id: number, cambio: { nombre?: string; estilo?: EstiloBus }) => {
    if (remoto) {
      await pedir(`/api/estilos/biblioteca/${id}`, { method: "PUT", body: JSON.stringify(cambio) });
      return recargar();
    }
    if (cambio.nombre && datos.biblioteca.some((e) => e.id !== id && e.nombre.toLowerCase() === cambio.nombre!.trim().toLowerCase())) {
      throw new Error(`Ya existe un estilo llamado «${cambio.nombre.trim()}»`);
    }
    local((d) => ({
      ...d,
      biblioteca: d.biblioteca.map((e) =>
        e.id === id ? { ...e, ...cambio, nombre: cambio.nombre?.trim() || e.nombre, actualizado_en: ahora(), actualizado_por: usuario } : e,
      ),
    }));
  };

  const eliminar = async (id: number) => {
    if (remoto) {
      await pedir(`/api/estilos/biblioteca/${id}`, { method: "DELETE" });
      return recargar();
    }
    const quitar = (m: Record<string, number | null>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v === id ? null : v]));
    local((d) =>
      conUsos({
        biblioteca: d.biblioteca.filter((e) => e.id !== id),
        asignaciones: { empresas: quitar(d.asignaciones.empresas), buses: quitar(d.asignaciones.buses) },
      }),
    );
  };

  const asignar = async (ambito: Ambito, ref: string, estiloId: number | null) => {
    if (remoto) {
      await pedir(`/api/estilos/${ambito}/${encodeURIComponent(ref)}`, {
        method: "PUT",
        body: JSON.stringify({ estilo_id: estiloId }),
      });
      return recargar();
    }
    const clave = ambito === "empresa" ? "empresas" : "buses";
    local((d) => conUsos({ ...d, asignaciones: { ...d.asignaciones, [clave]: { ...d.asignaciones[clave], [ref]: estiloId } } }));
  };

  const versiones = async (id: number): Promise<VersionEstilo[]> =>
    remoto ? parseList(await pedir(`/api/estilos/biblioteca/${id}/versiones`), parseVersionEstilo) : [];

  const restaurar = async (id: number, versionId: number) => {
    if (!remoto) return;
    await pedir(`/api/estilos/biblioteca/${id}/versiones/${versionId}/restaurar`, { method: "POST" });
    await recargar();
  };

  return { datos, error, recargar, crear, editar, eliminar, asignar, versiones, restaurar, compartido: remoto };
}

export type EstilosApi = ReturnType<typeof useEstilos>;
