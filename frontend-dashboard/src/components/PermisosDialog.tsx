import { useEffect, useId, useRef, useState } from "react";
import type { Role } from "../hooks/useSession";
import { ROLE_NAMES } from "../hooks/useSession";
import { widgetDef } from "../lib/layout";

/** Fila de GET /api/permisos: permisos de un rol en una empresa. */
interface FilaPermisos {
  empresa_id: string;
  empresa_nombre: string;
  rol: Role;
  otorgables: string[];
  por_defecto: { widgets: string[]; exportar: boolean };
  widgets: string[];
  exportar: boolean;
  personalizado: boolean;
  actualizado_en: string | null;
  actualizado_por: string | null;
}

const esFila = (v: unknown): v is FilaPermisos => {
  const f = v as FilaPermisos;
  return (
    typeof f === "object" && f !== null && typeof f.empresa_id === "string" && typeof f.rol === "string" &&
    Array.isArray(f.otorgables) && Array.isArray(f.widgets) && typeof f.exportar === "boolean"
  );
};

const VISTAS = [
  { id: "flota", titulo: "Resumen de flota" },
  { id: "unidad", titulo: "Detalle de la unidad" },
] as const;

/**
 * Permisos de vista: qué paneles ve cada rol de cada empresa.
 * Técnico → responsable y chofer de cualquier empresa. Responsable → chofer de su empresa.
 * El backend valida todo (app/security/permisos.py); aquí solo se presenta.
 */
export function PermisosDialog({ onClose, nombreEmpresa }: { onClose: () => void; nombreEmpresa: (id: string) => string }) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [filas, setFilas] = useState<FilaPermisos[]>();
  const [error, setError] = useState<string>();
  const [empresa, setEmpresa] = useState<string>();

  useEffect(() => {
    dialog.current?.showModal();
    fetch("/api/permisos", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`Error ${r.status}`))))
      .then((v: unknown) => {
        const fs = Array.isArray(v) ? v.filter(esFila) : [];
        setFilas(fs);
        setEmpresa(fs[0]?.empresa_id);
      })
      .catch(() => setError("No se pudieron cargar los permisos."));
  }, []);

  const empresas = [...new Map((filas ?? []).map((f) => [f.empresa_id, f.empresa_nombre])).entries()];
  const deEmpresa = (filas ?? []).filter((f) => f.empresa_id === empresa);
  const actualizar = (f: FilaPermisos) =>
    setFilas((fs) => fs?.map((x) => (x.empresa_id === f.empresa_id && x.rol === f.rol ? f : x)));

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      onClick={(e) => e.target === dialog.current && onClose()}
      aria-labelledby={`${id}-t`}
      className="max-h-[calc(100vh-2rem)] w-[min(56rem,calc(100vw-2rem))] rounded-2xl border border-line bg-surface p-0 text-ink shadow-[0_16px_48px_rgb(16_24_40/0.2)] backdrop:bg-ink/30"
    >
      <div className="sticky top-0 z-10 flex flex-wrap items-start justify-between gap-3 border-b border-line bg-surface px-6 py-4">
        <div>
          <h2 id={`${id}-t`} className="text-lg font-semibold tracking-tight">Permisos de vista</h2>
          <p className="mt-0.5 text-sm text-muted">
            Elige qué paneles puede ver cada rol. Cada usuario acomoda su panel dentro de lo que le otorgues; los
            cambios le llegan en unos segundos, sin recargar.
          </p>
        </div>
        <button onClick={onClose} aria-label="Cerrar" className="grid size-8 place-items-center rounded-md text-muted hover:bg-canvas hover:text-ink">
          ×
        </button>
      </div>

      <div className="space-y-5 px-6 py-5">
        {error && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">{error}</p>}
        {!filas && !error && <p className="text-sm text-muted">Cargando…</p>}

        {empresas.length > 1 && (
          <div role="tablist" aria-label="Empresa" className="flex flex-wrap gap-1 rounded-lg bg-canvas p-1">
            {empresas.map(([eid]) => (
              <button
                key={eid}
                role="tab"
                aria-selected={empresa === eid}
                onClick={() => setEmpresa(eid)}
                className={`min-h-8 rounded-md px-3 text-sm font-medium transition-colors ${
                  empresa === eid ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"
                }`}
              >
                {nombreEmpresa(eid)}
              </button>
            ))}
          </div>
        )}

        <div className={`grid gap-5 ${deEmpresa.length > 1 ? "lg:grid-cols-2" : ""}`}>
          {deEmpresa.map((f) => (
            <EditorRol
              key={`${f.empresa_id}-${f.rol}`}
              fila={f}
              empresaNombre={nombreEmpresa(f.empresa_id)}
              todasLasEmpresas={empresas.length > 1 ? empresas.map(([e]) => e) : undefined}
              onGuardado={(nuevas) => nuevas.forEach(actualizar)}
              base={(filas ?? []).filter((x) => x.rol === f.rol)}
            />
          ))}
        </div>
      </div>
    </dialog>
  );
}

function EditorRol({
  fila,
  empresaNombre,
  todasLasEmpresas,
  base,
  onGuardado,
}: {
  fila: FilaPermisos;
  empresaNombre: string;
  /** Solo técnico con varias empresas: permite aplicar el mismo permiso a todas. */
  todasLasEmpresas?: string[];
  base: FilaPermisos[];
  onGuardado: (filas: FilaPermisos[]) => void;
}) {
  const [widgets, setWidgets] = useState(new Set(fila.widgets));
  const [exportar, setExportar] = useState(fila.exportar);
  const [todas, setTodas] = useState(false);
  const [estado, setEstado] = useState<{ tipo: "ok" | "error"; texto: string }>();
  const [guardando, setGuardando] = useState(false);

  const sucio = exportar !== fila.exportar || widgets.size !== fila.widgets.length || fila.widgets.some((w) => !widgets.has(w));
  const toggle = (w: string) =>
    setWidgets((s) => {
      const n = new Set(s);
      if (n.has(w)) n.delete(w);
      else n.add(w);
      return n;
    });

  const guardar = async () => {
    setGuardando(true);
    setEstado(undefined);
    const destinos = todas && todasLasEmpresas ? todasLasEmpresas : [fila.empresa_id];
    const body = JSON.stringify({ widgets: [...widgets], exportar });
    const guardadas: FilaPermisos[] = [];
    try {
      for (const eid of destinos) {
        const r = await fetch(`/api/permisos/${encodeURIComponent(eid)}/${fila.rol}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body,
        });
        if (!r.ok) {
          const d = await r.json().catch(() => null);
          throw new Error(typeof d?.detail === "string" ? d.detail : `Error ${r.status}`);
        }
        const g = await r.json();
        const previa = base.find((b) => b.empresa_id === eid) ?? fila;
        guardadas.push({ ...previa, widgets: g.widgets, exportar: g.exportar, personalizado: true, actualizado_en: g.actualizado_en, actualizado_por: g.actualizado_por });
      }
      onGuardado(guardadas);
      setEstado({ tipo: "ok", texto: destinos.length > 1 ? `Guardado en ${destinos.length} empresas` : "Guardado" });
    } catch (e) {
      if (guardadas.length) onGuardado(guardadas);
      setEstado({ tipo: "error", texto: e instanceof Error ? e.message : "No se pudo guardar" });
    } finally {
      setGuardando(false);
    }
  };

  return (
    <section className="rounded-xl border border-line p-4" aria-label={`${ROLE_NAMES[fila.rol]} de ${empresaNombre}`}>
      <header className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[15px] font-semibold">
          {ROLE_NAMES[fila.rol]} <span className="font-normal text-muted">· {empresaNombre}</span>
        </h3>
        <span className="tabular text-xs text-muted">
          {widgets.size} de {fila.otorgables.length} paneles
        </span>
      </header>
      <p className="mb-3 text-xs text-muted">
        {fila.personalizado && fila.actualizado_por
          ? `Configurado por ${fila.actualizado_por}${fila.actualizado_en ? ` el ${new Date(fila.actualizado_en).toLocaleString("es-MX", { dateStyle: "medium", timeStyle: "short" })}` : ""}`
          : "Usando los permisos por defecto."}
        {" "}El gemelo 3D y las lecturas de sensores siempre son visibles.
      </p>

      {VISTAS.map((v) => {
        const ids = fila.otorgables.filter((w) => widgetDef(w)?.vista === v.id);
        if (ids.length === 0) return null;
        return (
          <fieldset key={v.id} className="mb-3">
            <legend className="mb-1.5 flex w-full items-center justify-between text-xs font-medium text-muted">
              {v.titulo}
              <span className="flex gap-2">
                <button type="button" className="text-accent hover:underline" onClick={() => setWidgets((s) => new Set([...s, ...ids]))}>
                  Todos
                </button>
                <button type="button" className="text-accent hover:underline" onClick={() => setWidgets((s) => new Set([...s].filter((w) => !ids.includes(w))))}>
                  Ninguno
                </button>
              </span>
            </legend>
            <ul className="space-y-0.5">
              {ids.map((w) => {
                const def = widgetDef(w);
                return (
                  <li key={w}>
                    <label className="flex cursor-pointer items-start gap-2.5 rounded-md px-2 py-1.5 hover:bg-canvas">
                      <input
                        type="checkbox"
                        checked={widgets.has(w)}
                        onChange={() => toggle(w)}
                        className="mt-0.5 size-4 shrink-0 accent-[var(--color-accent)]"
                      />
                      <span className="min-w-0 text-sm">
                        <span className="text-ink">{def?.titulo ?? w}</span>
                        {def?.descripcion && <span className="block text-xs text-muted">{def.descripcion}</span>}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </fieldset>
        );
      })}

      <label className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-canvas">
        <input type="checkbox" checked={exportar} onChange={(e) => setExportar(e.target.checked)} className="size-4 accent-[var(--color-accent)]" />
        Puede exportar alertas a CSV
      </label>

      {todasLasEmpresas && (
        <label className="mt-1 flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-canvas">
          <input type="checkbox" checked={todas} onChange={(e) => setTodas(e.target.checked)} className="size-4 accent-[var(--color-accent)]" />
          Aplicar a {ROLE_NAMES[fila.rol].toLowerCase()} de todas las empresas
        </label>
      )}

      {estado && (
        <p role={estado.tipo === "error" ? "alert" : "status"} className={`mt-3 rounded-lg px-3 py-2 text-sm ${estado.tipo === "error" ? "bg-bad-soft text-bad" : "bg-ok-soft text-ok"}`}>
          {estado.texto}
        </p>
      )}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => {
            setWidgets(new Set(fila.por_defecto.widgets));
            setExportar(fila.por_defecto.exportar);
          }}
          className="h-9 rounded-lg px-3 text-sm font-medium text-accent hover:bg-accent-soft"
        >
          Valores por defecto
        </button>
        <button
          type="button"
          onClick={guardar}
          disabled={guardando || (!sucio && !todas)}
          className="h-9 rounded-lg bg-accent px-4 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
        >
          {guardando ? "Guardando…" : "Guardar"}
        </button>
      </div>
    </section>
  );
}
