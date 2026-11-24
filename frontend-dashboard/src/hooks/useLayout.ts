import { useCallback, useMemo, useRef, useState } from "react";
import {
  claveUnidad,
  claveVista,
  escribir,
  layoutPorDefecto,
  leer,
  normalizar,
  type Ancho,
  type Vista,
  type WidgetItem,
} from "../lib/layout";
import type { Role } from "./useSession";

/**
 * Diseño de un panel. En la vista "unidad", `bus` permite un diseño propio para esa unidad
 * (`propio`); si no lo tiene, usa el diseño común de la vista.
 *
 * Si el almacenamiento del navegador no está disponible, los cambios se conservan en memoria
 * mientras la página esté abierta.
 */
export function useLayout(usuario: string, role: Role, vista: Vista, bus?: string, otorgados?: readonly string[]) {
  const [rev, setRev] = useState(0);
  // Copia en memoria por clave: funciona aunque localStorage falle.
  const memoria = useRef(new Map<string, WidgetItem[] | undefined>());

  const kVista = claveVista(usuario, vista);
  const kBus = vista === "unidad" && bus ? claveUnidad(usuario, bus) : undefined;

  const cargar = useCallback(
    (k: string): WidgetItem[] | undefined => {
      const raw = memoria.current.has(k) ? memoria.current.get(k) : leer(k);
      // Se normaliza SIEMPRE contra los permisos vigentes: si te quitan un panel, desaparece aunque lo
      // tuvieras guardado; si te otorgan uno nuevo, aparece al final.
      return raw === undefined ? undefined : normalizar(raw, vista, role, otorgados);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [vista, role, otorgados?.join(",")],
  );

  const { items, propio } = useMemo(() => {
    const over = kBus ? cargar(kBus) : undefined;
    if (over) return { items: over, propio: true };
    return { items: cargar(kVista) ?? layoutPorDefecto(vista, role, otorgados), propio: false };
    // rev fuerza la relectura tras guardar
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kVista, kBus, cargar, rev]);

  const guardar = useCallback(
    (k: string, v: WidgetItem[] | undefined) => {
      memoria.current.set(k, v);
      escribir(k, v);
      setRev((r) => r + 1);
    },
    [],
  );

  const clave = propio && kBus ? kBus : kVista;
  const setItems = (next: WidgetItem[]) => guardar(clave, next);
  const update = (id: string, patch: Partial<Omit<WidgetItem, "id" | "config">>) =>
    setItems(items.map((i) => (i.id === id ? { ...i, ...patch } : i)));

  return {
    items,
    /** La unidad tiene un diseño propio (distinto del común de la vista). */
    propio,
    setItems,
    setConfig: (id: string, patch: Record<string, string>) =>
      setItems(items.map((i) => (i.id === id ? { ...i, config: { ...i.config, ...patch } } : i))),
    setAncho: (id: string, ancho: Ancho) => update(id, { ancho }),
    setVisible: (id: string, visible: boolean) => update(id, { visible }),
    /** Mueve un widget a la posición de otro (arrastrar y soltar) o una posición arriba/abajo. */
    mover: (id: string, destino: string | -1 | 1) => {
      const from = items.findIndex((i) => i.id === id);
      if (from < 0) return;
      let to: number;
      if (typeof destino === "number") {
        // Salta los ocultos: "subir" lo coloca antes del widget visible anterior.
        const visibles = items.map((it, idx) => ({ it, idx })).filter(({ it }) => it.visible);
        const pos = visibles.findIndex(({ idx }) => idx === from);
        const vecino = visibles[pos + destino];
        if (!vecino) return;
        to = vecino.idx;
      } else {
        to = items.findIndex((i) => i.id === destino);
      }
      if (to < 0 || to === from) return;
      const next = [...items];
      const [it] = next.splice(from, 1);
      next.splice(to, 0, it);
      setItems(next);
    },
    /** Restablece el diseño del ámbito actual (la unidad, si tiene diseño propio; si no, la vista). */
    restablecer: () => guardar(clave, propio ? layoutPorDefecto(vista, role, otorgados) : undefined),
    /** Activa (copiando el diseño actual) o quita el diseño propio de la unidad. */
    setPropio: (on: boolean) => {
      if (!kBus) return;
      guardar(kBus, on ? items : undefined);
    },
  };
}

export type LayoutApi = ReturnType<typeof useLayout>;
