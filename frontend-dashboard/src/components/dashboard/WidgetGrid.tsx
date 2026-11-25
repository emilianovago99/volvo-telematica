import { motion } from "motion/react";
import { useState, type ReactNode } from "react";
import { itemReveal, listReveal } from "../ui/motion";
import type { LayoutApi } from "../../hooks/useLayout";
import { ANCHOS, widgetDef, type Ancho, type WidgetItem } from "../../lib/layout";

const COLUMNAS: Record<Ancho, number> = { tercio: 2, mitad: 3, dos_tercios: 4, completo: 6 };
// Clases literales (Tailwind solo genera las que aparecen escritas en el código).
const SPAN: Record<number, string> = {
  2: "lg:col-span-2",
  3: "lg:col-span-3",
  4: "lg:col-span-4",
  5: "lg:col-span-5",
  6: "lg:col-span-6",
};

/**
 * Columnas (de 6) de cada panel. Si una fila queda incompleta, el último panel de esa fila se estira hasta
 * llenarla: así no quedan huecos aunque el usuario oculte paneles o tenga pocos (p. ej. el chofer).
 */
function rellenarFilas(cols: number[]): number[] {
  const out = [...cols];
  let pos = 0;
  let ultimo = -1;
  out.forEach((c, i) => {
    if (pos + c > 6 && ultimo >= 0) {
      out[ultimo] += 6 - pos;
      pos = 0;
    }
    pos += c;
    ultimo = i;
    if (pos >= 6) {
      pos = 0;
      ultimo = -1;
    }
  });
  if (ultimo >= 0 && pos > 0) out[ultimo] += 6 - pos;
  return out;
}
import { IconPlus, IconReset } from "../icons";

export interface WidgetView {
  /** Junto al título (conteo, periodo…). */
  meta?: ReactNode;
  /** A la derecha del encabezado (controles propios del widget). */
  action?: ReactNode;
  body: ReactNode;
}

/**
 * Cuadrícula de widgets de 6 columnas (en pantallas chicas, una sola columna).
 * `render` devuelve el contenido de cada widget, o null si no aplica en este contexto.
 */
export function WidgetGrid({
  layout,
  render,
  titulo,
  unidad,
  solo,
}: {
  layout: LayoutApi;
  render: (item: WidgetItem) => WidgetView | null;
  /** Encabezado de la cuadrícula (p. ej. "Resumen de la flota"). */
  titulo?: ReactNode;
  /** Vista de unidad: permite el diseño propio de esta unidad. */
  unidad?: string;
  /** Solo estos widgets (los de la pestaña activa); el orden lo sigue decidiendo el usuario. */
  solo?: readonly string[];
}) {
  const [editando, setEditando] = useState(false);
  const [arrastrando, setArrastrando] = useState<string>();
  const [sobre, setSobre] = useState<string>();

  const enAlcance = solo ? layout.items.filter((i) => solo.includes(i.id)) : layout.items;
  const vistas = enAlcance
    .filter((i) => i.visible)
    .map((item) => ({ item, view: render(item) }))
    .filter((x): x is { item: WidgetItem; view: WidgetView } => x.view !== null);
  const ocultos = enAlcance.filter((i) => !i.visible && render(i) !== null);
  const columnas = rellenarFilas(vistas.map((v) => COLUMNAS[v.item.ancho]));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">{titulo}</div>
        {enAlcance.length > 0 && <button
          onClick={() => setEditando((e) => !e)}
          aria-pressed={editando}
          className={`h-8 rounded-lg border px-3 text-sm font-medium transition-colors duration-200 ${
            editando ? "border-accent bg-accent text-white" : "border-line bg-surface text-ink hover:bg-canvas"
          }`}
        >
          {editando ? "Listo" : "Personalizar"}
        </button>}
      </div>

      {editando && (
        <div className="space-y-3 rounded-xl border border-dashed border-accent/40 bg-accent-soft/40 p-4 text-sm">
          <p className="text-muted">
            Arrastra los paneles para reordenarlos (o usa las flechas), cambia su ancho u ocúltalos. Los cambios se
            guardan en este navegador.
          </p>
          {unidad && (
            <label className="flex items-center gap-2 font-medium text-ink">
              <input
                type="checkbox"
                checked={layout.propio}
                onChange={(e) => layout.setPropio(e.target.checked)}
                className="size-4 accent-[var(--color-accent)]"
              />
              Diseño propio para {unidad}
              <span className="font-normal text-muted">
                {layout.propio ? "(solo esta unidad)" : "(si no, se aplica a todas las unidades)"}
              </span>
            </label>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {ocultos.length > 0 && <span className="text-muted">Agregar:</span>}
            {ocultos.map((i) => (
              <button
                key={i.id}
                onClick={() => layout.setVisible(i.id, true)}
                title={widgetDef(i.id)?.descripcion}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-line bg-surface px-2.5 font-medium text-ink hover:border-accent"
              >
                <IconPlus width={14} height={14} /> {widgetDef(i.id)?.titulo}
              </button>
            ))}
            <button
              onClick={layout.restablecer}
              className="ml-auto inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 font-medium text-accent hover:bg-accent-soft"
            >
              <IconReset width={14} height={14} /> Restablecer
            </button>
          </div>
        </div>
      )}

      <motion.div variants={listReveal} initial="hidden" animate="shown" className="grid gap-6 lg:grid-cols-6 lg:items-start">
        {vistas.map(({ item, view }, idx) => {
          // Al personalizar se ven los anchos reales; fuera de ese modo, las filas se completan.
          const cols = editando ? COLUMNAS[item.ancho] : columnas[idx];
          const def = widgetDef(item.id);
          const span = SPAN[cols] ?? "lg:col-span-6";
          return (
            // Envoltura animada (entrada escalonada y reacomodo suave al reordenar); la sección conserva el
            // arrastre nativo de HTML5, que choca con los gestos de motion si se pone en el mismo elemento.
            <motion.div key={item.id} layout="position" variants={itemReveal} className={`min-w-0 ${span}`}>
            <section
              id={`widget-${item.id}`}
              aria-label={def?.titulo}
              draggable={editando}
              onDragStart={(e) => {
                setArrastrando(item.id);
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragOver={(e) => {
                if (!arrastrando) return;
                e.preventDefault();
                setSobre(item.id);
              }}
              onDragLeave={() => setSobre((s) => (s === item.id ? undefined : s))}
              onDrop={(e) => {
                e.preventDefault();
                if (arrastrando) layout.mover(arrastrando, item.id);
                setArrastrando(undefined);
                setSobre(undefined);
              }}
              onDragEnd={() => {
                setArrastrando(undefined);
                setSobre(undefined);
              }}
              className={`h-full min-w-0 scroll-mt-32 rounded-2xl border bg-surface shadow-[var(--shadow-card)] transition-[border-color,opacity,box-shadow] duration-200 hover:shadow-[var(--shadow-raised)] ${
                editando ? "cursor-grab border-dashed border-subtle/60" : "border-line"
              } ${sobre === item.id && arrastrando !== item.id ? "border-accent ring-2 ring-accent/30" : ""} ${
                arrastrando === item.id ? "opacity-50" : ""
              }`}
            >
              <header className="flex flex-wrap items-center justify-between gap-3 px-5 pb-3 pt-4">
                <div className="flex min-w-0 items-center gap-2.5">
                  {editando ? (
                    <span aria-hidden className="select-none text-subtle">⠿</span>
                  ) : (
                    <span aria-hidden className="h-4 w-1 rounded-full bg-linear-to-b from-accent to-sky" />
                  )}
                  <h2 className="text-[15px] font-semibold tracking-tight text-ink">{def?.titulo}</h2>
                  {view.meta}
                </div>
                {editando ? (
                  <EditControls
                    item={item}
                    anterior={vistas[idx - 1]?.item.id}
                    siguiente={vistas[idx + 1]?.item.id}
                    layout={layout}
                  />
                ) : (
                  view.action
                )}
              </header>
              <div className="px-5 pb-5">{view.body}</div>
            </section>
            </motion.div>
          );
        })}
      </motion.div>

      {vistas.length === 0 && (
        <p className="rounded-xl border border-dashed border-line p-6 text-center text-sm text-muted">
          {ocultos.length > 0 ? (
            <>
              Todos los paneles están ocultos. Usa <strong>Personalizar</strong> para agregarlos.
            </>
          ) : (
            "No tienes paneles asignados en esta vista. Pide acceso a tu responsable o a un técnico."
          )}
        </p>
      )}
    </div>
  );
}

/** `anterior`/`siguiente` = widget visible vecino en esta cuadrícula (se mueve a su lugar). */
function EditControls({
  item,
  anterior,
  siguiente,
  layout,
}: {
  item: WidgetItem;
  anterior?: string;
  siguiente?: string;
  layout: LayoutApi;
}) {
  const titulo = widgetDef(item.id)?.titulo ?? item.id;
  const btn = "grid size-8 place-items-center rounded-md text-muted hover:bg-canvas hover:text-ink disabled:opacity-30";
  return (
    <div className="flex items-center gap-1">
      <button className={btn} disabled={!anterior} onClick={() => anterior && layout.mover(item.id, anterior)} aria-label={`Subir ${titulo}`}>↑</button>
      <button className={btn} disabled={!siguiente} onClick={() => siguiente && layout.mover(item.id, siguiente)} aria-label={`Bajar ${titulo}`}>↓</button>
      <label className="sr-only" htmlFor={`ancho-${item.id}`}>Ancho de {titulo}</label>
      <select
        id={`ancho-${item.id}`}
        value={item.ancho}
        onChange={(e) => layout.setAncho(item.id, e.target.value as Ancho)}
        className="h-8 rounded-md border border-line bg-surface px-1.5 text-xs text-ink"
      >
        {ANCHOS.map((a) => (
          <option key={a.id} value={a.id}>{a.label}</option>
        ))}
      </select>
      <button
        className="h-8 rounded-md px-2 text-xs font-medium text-bad hover:bg-bad-soft"
        onClick={() => layout.setVisible(item.id, false)}
        aria-label={`Ocultar ${titulo}`}
      >
        Ocultar
      </button>
    </div>
  );
}
