import { useEffect, useId, useRef, useState } from "react";
import { COLORES_EMPRESA, MAX_ABREV, MAX_NOMBRE, abrevPorDefecto, type EmpresasApi, type EmpresaVista } from "../lib/empresas";
import { IconWarning } from "./icons";

export interface EmpresaItem {
  id: string;
  nombre: string;
  unidades: number;
  atencion: number; // unidades con algún sensor en atención
  sinDatos: number; // unidades sin lecturas o con lecturas viejas
  alertas: number;
}

/** Marca de empresa: cuadro de color con la abreviatura (el nombre va siempre al lado). */
export function EmpresaTag({ empresa, size = "md" }: { empresa: Pick<EmpresaVista, "abrev" | "color">; size?: "sm" | "md" }) {
  return (
    <span
      aria-hidden
      className={`inline-grid shrink-0 place-items-center rounded-md font-semibold leading-none text-white ${
        size === "sm" ? "h-5 min-w-5 px-1 text-[10px]" : "h-7 min-w-7 px-1.5 text-[11px]"
      }`}
      style={{ background: empresa.color, textShadow: "0 1px 1px rgb(0 0 0 / 0.35)" }}
    >
      {empresa.abrev}
    </span>
  );
}

/** Capa de empresas (solo técnico): resumen de la flota de cada una; al elegirla se abren sus unidades. */
export function EmpresaSwitcher({
  empresas,
  resumen,
  api,
  onSelect,
}: {
  empresas: EmpresaVista[];
  resumen: EmpresaItem[];
  api: EmpresasApi;
  onSelect: (id: string) => void;
}) {
  const [editando, setEditando] = useState<string>();
  return (
    <div role="group" aria-label="Empresas" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {empresas.map((emp) => {
        const e = resumen.find((r) => r.id === emp.id);
        if (!e) return null;
        return (
          <div
            key={e.id}
            className="group relative overflow-hidden rounded-xl border border-line bg-surface transition-colors duration-200 hover:border-accent"
          >
            <span aria-hidden className="absolute inset-y-0 left-0 w-1" style={{ background: emp.color }} />
            <button onClick={() => onSelect(e.id)} className="block w-full p-4 pl-5 pr-20 text-left">
              <span className="flex items-center gap-2.5">
                <EmpresaTag empresa={emp} />
                <span className="min-w-0">
                  <span className="block truncate text-[15px] font-semibold text-ink">{emp.nombre}</span>
                  {emp.personalizada && emp.nombre !== emp.nombreOriginal && (
                    <span className="block truncate text-xs text-muted">{emp.nombreOriginal}</span>
                  )}
                </span>
              </span>
              <span className="tabular mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                <span className="text-muted">
                  {e.unidades} {e.unidades === 1 ? "unidad" : "unidades"}
                </span>
                {e.atencion > 0 ? (
                  <span className="inline-flex items-center gap-1 font-medium text-warn">
                    <IconWarning width={12} height={12} />
                    {e.atencion} en atención
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-ok">
                    <span className="size-1.5 rounded-full bg-ok" aria-hidden />
                    Sin pendientes
                  </span>
                )}
                {e.sinDatos > 0 && <span className="text-muted">{e.sinDatos} sin datos recientes</span>}
                {e.alertas > 0 && (
                  <span className="text-muted">
                    {e.alertas} {e.alertas === 1 ? "alerta" : "alertas"} 24 h
                  </span>
                )}
              </span>
            </button>
            <span className="absolute right-2 top-2 flex gap-0.5">
              <button
                onClick={() => api.fijar(emp.id, !emp.fijada)}
                aria-pressed={emp.fijada}
                aria-label={emp.fijada ? `Desfijar ${emp.nombre}` : `Fijar ${emp.nombre} al inicio`}
                title={emp.fijada ? "Fijada al inicio" : "Fijar al inicio"}
                className={`grid size-8 place-items-center rounded-md text-base transition-colors hover:bg-canvas ${
                  emp.fijada ? "text-warn" : "text-subtle opacity-60 group-hover:opacity-100"
                }`}
              >
                {emp.fijada ? "★" : "☆"}
              </button>
              {api.puedeEditar && (
                <button
                  onClick={() => setEditando(emp.id)}
                  aria-label={`Editar ${emp.nombre}`}
                  title="Editar nombre y color"
                  className="grid size-8 place-items-center rounded-md text-subtle opacity-60 transition-colors hover:bg-canvas hover:text-ink group-hover:opacity-100"
                >
                  ✎
                </button>
              )}
            </span>
            {editando === emp.id && <EmpresaEditor empresa={emp} api={api} onClose={() => setEditando(undefined)} />}
          </div>
        );
      })}
    </div>
  );
}

/** Editor de la personalización de una empresa (diálogo modal). */
export function EmpresaEditor({ empresa, api, onClose }: { empresa: EmpresaVista; api: EmpresasApi; onClose: () => void }) {
  const id = useId();
  const [nombre, setNombre] = useState(empresa.nombre);
  const [abrev, setAbrev] = useState(empresa.abrev);
  const [abrevTocada, setAbrevTocada] = useState(false);
  const [color, setColor] = useState(empresa.colorId);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string>();
  const dialog = useRef<HTMLDialogElement>(null);
  const hex = COLORES_EMPRESA.find((c) => c.id === color)?.hex ?? empresa.color;
  const abrevMostrada = abrevTocada ? abrev : abrevPorDefecto(nombre || empresa.nombreOriginal);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const ejecutar = async (accion: () => Promise<void>) => {
    setGuardando(true);
    setError(undefined);
    try {
      await accion();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo guardar");
    } finally {
      setGuardando(false);
    }
  };

  const guardar = () =>
    ejecutar(() =>
      api.editar(empresa.id, {
        // Igual al oficial o a lo calculado = sin personalizar (null).
        nombre: nombre.trim() === empresa.nombreOriginal ? null : nombre,
        abrev: abrevTocada ? abrev : null,
        color,
      }),
    );

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      onClick={(e) => e.target === dialog.current && onClose()}
      aria-labelledby={`${id}-t`}
      className="w-[min(26rem,calc(100vw-2rem))] rounded-2xl border border-line bg-surface p-0 text-ink shadow-[0_16px_48px_rgb(16_24_40/0.2)] backdrop:bg-ink/30"
    >
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          guardar();
        }}
        className="space-y-5 p-6"
      >
        <div>
          <h2 id={`${id}-t`} className="text-lg font-semibold tracking-tight">Personalizar empresa</h2>
          <p className="mt-1 text-sm text-muted">
            {api.compartido
              ? "El cambio se aplica para todos los usuarios que ven esta empresa."
              : "Modo demo: el cambio se guarda solo en este navegador."}{" "}
            Nombre oficial: <strong className="text-ink">{empresa.nombreOriginal}</strong>
          </p>
          {empresa.actualizadoPor && empresa.personalizada && (
            <p className="mt-1 text-xs text-muted">
              Último cambio por <strong className="text-ink">{empresa.actualizadoPor}</strong>
              {empresa.actualizadoEn && ` el ${new Date(empresa.actualizadoEn).toLocaleString("es-MX", { dateStyle: "medium", timeStyle: "short" })}`}
            </p>
          )}
        </div>

        <div className="flex items-center gap-3 rounded-lg bg-canvas p-3">
          <EmpresaTag empresa={{ abrev: abrevMostrada || "?", color: hex }} />
          <span className="truncate font-semibold">{nombre || empresa.nombreOriginal}</span>
        </div>

        <div className="grid grid-cols-[1fr_6rem] gap-3">
          <label className="text-sm font-medium">
            Nombre visible
            <input
              value={nombre}
              maxLength={MAX_NOMBRE}
              onChange={(e) => setNombre(e.target.value)}
              placeholder={empresa.nombreOriginal}
              className="mt-1 h-9 w-full rounded-md border border-line px-2 font-normal focus:border-accent"
              autoFocus
            />
          </label>
          <label className="text-sm font-medium">
            Abreviatura
            <input
              value={abrevMostrada}
              maxLength={MAX_ABREV}
              onChange={(e) => {
                setAbrevTocada(true);
                setAbrev(e.target.value.toUpperCase());
              }}
              className="mt-1 h-9 w-full rounded-md border border-line px-2 font-normal uppercase focus:border-accent"
            />
          </label>
        </div>

        <fieldset>
          <legend className="text-sm font-medium">Color de identificación</legend>
          <div className="mt-2 flex flex-wrap gap-2">
            {COLORES_EMPRESA.map((c) => (
              <label key={c.id} className="cursor-pointer" title={c.nombre}>
                <input
                  type="radio"
                  name={`${id}-color`}
                  value={c.id}
                  checked={color === c.id}
                  onChange={() => setColor(c.id)}
                  className="peer sr-only"
                />
                <span
                  className="grid size-9 place-items-center rounded-full text-sm font-bold text-white ring-offset-2 transition-shadow peer-checked:ring-2 peer-checked:ring-ink peer-focus-visible:ring-2 peer-focus-visible:ring-accent"
                  style={{ background: c.hex }}
                >
                  {color === c.id ? "✓" : ""}
                </span>
                <span className="sr-only">{c.nombre}</span>
              </label>
            ))}
          </div>
        </fieldset>

        {error && (
          <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">
            {error}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <button
            type="button"
            onClick={() => ejecutar(() => api.restablecer(empresa.id))}
            disabled={!empresa.personalizada || guardando}
            className="h-9 rounded-lg px-3 text-sm font-medium text-accent hover:bg-accent-soft disabled:opacity-40"
          >
            Restablecer
          </button>
          <span className="flex gap-2">
            <button type="button" onClick={onClose} className="h-9 rounded-lg border border-line px-3 text-sm font-medium hover:bg-canvas">
              Cancelar
            </button>
            <button
              type="submit"
              disabled={guardando}
              className="h-9 rounded-lg bg-accent px-4 text-sm font-medium text-white hover:opacity-90 disabled:opacity-60"
            >
              {guardando ? "Guardando…" : "Guardar"}
            </button>
          </span>
        </div>
      </form>
    </dialog>
  );
}
