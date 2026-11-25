import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useReducedMotion } from "../hooks/useReducedMotion";
import {
  estiloALibrea,
  estiloEfectivo,
  LIBREAS,
  libreaAEstilo,
  libreaDe,
  type EstilosFlota,
  type LibreaId,
  type Modelo,
} from "../lib/flota";
import type { EstiloBus } from "../types/telemetry";
import { ARTE_MAX_CHARS } from "../lib/validate";
import { BusTwin3D } from "./BusTwin3D";
import { LienzoArte } from "./LienzoArte";

type Alcance = "bus" | "empresa";

const BASES: { id: LibreaId; nombre: string; nota: string }[] = [
  { id: "tec-laguna", nombre: "Gatos Negros", nota: "Tec Laguna" },
  { id: "omnibus", nombre: "Omnibus", nota: "Franjas azules" },
  { id: "generica", nombre: "Genérico", nota: "Sobrio" },
];

const COLORES: { key: keyof EstiloBus; label: string }[] = [
  { key: "alta", label: "Parte alta" },
  { key: "baja", label: "Parte baja y faldón" },
  { key: "linea", label: "Línea del costado" },
  { key: "trim", label: "Pilares, marcos y defensas" },
  { key: "aire", label: "Equipo de A/C del techo" },
  { key: "letrero", label: "Letrero de ruta" },
  { key: "rotulacion", label: "Rotulación VOLVO" },
];

const HEX = /^#[0-9a-f]{6}$/i;
const fecha = (iso: string) => new Date(iso).toLocaleString("es-MX", { dateStyle: "medium", timeStyle: "short" });

/**
 * Personalizar el estilo (librea) de una unidad o de toda su empresa, con vista previa 3D en vivo.
 * Se guarda en el servidor para todos (técnico: cualquier empresa; responsable: la suya).
 */
export function EstiloEditor({
  busId,
  empresa,
  modelo,
  estilos,
  guardar,
  compartido,
  onClose,
}: {
  busId: string;
  empresa: { id: string; nombre: string };
  modelo: Modelo;
  estilos: EstilosFlota;
  guardar: (ambito: Alcance, ref: string, estilo: EstiloBus | null) => Promise<void>;
  /** true: se guarda en el servidor para todos; false (demo): solo en esta sesión. */
  compartido: boolean;
  onClose: () => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const reducedMotion = useReducedMotion();
  const efectivo = estiloEfectivo(estilos, empresa.id, busId);
  const [alcance, setAlcance] = useState<Alcance>(efectivo.origen === "unidad" ? "bus" : "empresa");
  const ref = alcance === "bus" ? busId : empresa.id;
  const guardado = alcance === "bus" ? estilos.buses[busId] : estilos.empresas[empresa.id];

  // Punto de partida del borrador según el alcance elegido.
  const inicial = useMemo<EstiloBus>(
    () =>
      alcance === "bus"
        ? efectivo.estilo
        : (estilos.empresas[empresa.id]?.estilo ?? libreaAEstilo(libreaDe(empresa.id))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [alcance],
  );
  const [borrador, setBorrador] = useState<EstiloBus>(inicial);
  useEffect(() => setBorrador(inicial), [inicial]);

  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string>();
  const arteGrande = (borrador.arte?.length ?? 0) > ARTE_MAX_CHARS;
  const valido =
    COLORES.every((c) => HEX.test(String(borrador[c.key]))) && borrador.franjas.every((f) => HEX.test(f)) && !arteGrande;
  const [pestana, setPestana] = useState<"colores" | "arte">("colores");
  const hayCambios = JSON.stringify(borrador) !== JSON.stringify(inicial);
  const [confirmar, setConfirmar] = useState(false);
  /** Clic fuera o Esc: si hay cambios sin guardar, primero se pregunta. */
  const intentarCerrar = () => (hayCambios ? setConfirmar(true) : onClose());

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const set = (patch: Partial<EstiloBus>) => setBorrador((b) => ({ ...b, ...patch }));
  /** Fila de color abierta (solo una a la vez): "alta", "baja"… o "franja-0"… */
  const [abierto, setAbierto] = useState<string>();
  const alternar = (k: string) => setAbierto((a) => (a === k ? undefined : k));

  const ejecutar = async (estilo: EstiloBus | null) => {
    setGuardando(true);
    setError(undefined);
    try {
      await guardar(alcance, ref, estilo);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo guardar");
    } finally {
      setGuardando(false);
    }
  };

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      onCancel={(e) => {
        // Esc: el navegador cerraría el diálogo sin preguntar.
        e.preventDefault();
        intentarCerrar();
      }}
      onClick={(e) => e.target === dialog.current && intentarCerrar()}
      aria-labelledby={`${id}-t`}
      className="m-auto h-[calc(100dvh-2rem)] max-h-[860px] w-[min(72rem,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-line bg-surface p-0 text-ink shadow-[0_16px_48px_rgb(16_24_40/0.2)] backdrop:bg-ink/30"
    >
      {/* Alto fijo: en escritorio vista previa | controles; en móvil vista previa arriba y controles debajo.
          Los controles tienen su propio scroll y la barra de botones queda siempre visible. */}
      <div className="flex h-full flex-col lg:grid lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]">
        {/* Vista previa 3D en vivo */}
        <div className="relative h-56 shrink-0 bg-linear-to-b from-[#eef2f4] to-[#dfe5e9] sm:h-72 lg:h-full">
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 p-4">
            <p className="text-xs font-medium text-muted">Vista previa</p>
            <p className="text-sm font-semibold text-ink">
              {alcance === "bus" ? busId : `Todas las unidades de ${empresa.nombre}`}
            </p>
            <p className="mt-0.5 text-xs text-muted">Arrastra para girarlo · rueda para acercar</p>
          </div>
          <BusTwin3D
            estados={{}}
            view="exterior"
            rotate={!reducedMotion}
            reducedMotion={reducedMotion}
            modelo={modelo}
            librea={estiloALibrea(borrador)}
            className="h-full w-full"
            distancia={1.6}
            wheelZoom
          />
        </div>

        {/* Controles */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (valido) void ejecutar(borrador);
          }}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-6">
            <div>
              <h2 id={`${id}-t`} className="text-lg font-semibold tracking-tight">Estilo del autobús</h2>
              <p className="mt-1 text-sm text-muted">
                {compartido
                  ? "Se aplica en el gemelo 3D para todos los usuarios que ven esta empresa."
                  : "Modo demo: el cambio dura solo esta sesión."}
              </p>
            </div>

            <fieldset>
              <legend className="mb-2 text-sm font-medium">Aplicar a</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {(
                  [
                    { id: "bus", titulo: `Solo ${busId}`, nota: "Esta unidad tendrá su propio estilo" },
                    { id: "empresa", titulo: `Toda ${empresa.nombre}`, nota: "Unidades sin estilo propio" },
                  ] as const
                ).map((o) => (
                  <label
                    key={o.id}
                    className={`cursor-pointer rounded-lg border p-3 text-sm transition-colors ${
                      alcance === o.id ? "border-accent bg-accent-soft" : "border-line hover:border-subtle"
                    }`}
                  >
                    <input
                      type="radio"
                      name={`${id}-alcance`}
                      className="sr-only"
                      checked={alcance === o.id}
                      onChange={() => setAlcance(o.id)}
                    />
                    <span className="block font-medium">{o.titulo}</span>
                    <span className="block text-xs text-muted">{o.nota}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <div role="tablist" aria-label="Qué editar" className="flex gap-1 border-b border-line">
              {(
                [
                  { id: "colores", label: "Colores" },
                  { id: "arte", label: "Arte y logo" },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={pestana === t.id}
                  onClick={() => setPestana(t.id)}
                  className={`-mb-px border-b-2 px-3 pb-2 text-sm font-medium transition-colors ${
                    pestana === t.id ? "border-accent text-ink" : "border-transparent text-muted hover:text-ink"
                  }`}
                >
                  {t.label}
                  {t.id === "arte" && borrador.arte && <span className="ml-1.5 inline-block size-1.5 rounded-full bg-accent align-middle" />}
                </button>
              ))}
            </div>

            {pestana === "arte" ? (
              <div className="space-y-2">
                <p className="text-sm text-muted">
                  Dibuja a mano alzada, escribe un texto o coloca un logo sobre el costado. Se ve al instante en el
                  autobús, en ambos costados.
                </p>
                <LienzoArte
                  value={borrador.arte}
                  onChange={(arte) => set({ arte })}
                  modelo={modelo}
                  alta={borrador.alta}
                  baja={borrador.baja}
                  sugeridos={SUGERIDOS}
                />
              </div>
            ) : (
              <>
            <fieldset>
              <legend className="mb-2 text-sm font-medium">Estilo base</legend>
              <div className="grid grid-cols-3 gap-2">
                {BASES.map((b) => {
                  const l = LIBREAS[b.id];
                  const activo = borrador.base === b.id;
                  return (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => setBorrador((b) => ({ ...libreaAEstilo(l), arte: b.arte }))}
                      aria-pressed={activo}
                      className={`overflow-hidden rounded-lg border text-left text-xs transition-colors ${
                        activo ? "border-accent ring-2 ring-accent/30" : "border-line hover:border-subtle"
                      }`}
                    >
                      <span aria-hidden className="relative block h-10" style={{ background: l.alta }}>
                        <span className="absolute inset-x-0 bottom-0 h-1/2" style={{ background: l.baja }} />
                        <span
                          className="absolute inset-x-0 h-[3px]"
                          style={{ background: l.linea.color, bottom: l.linea.altura === "alta" ? "55%" : "48%" }}
                        />
                        {l.franjas?.map((f, i) => (
                          <span
                            key={f}
                            className="absolute bottom-0 h-full w-1.5 -skew-x-[30deg]"
                            style={{ background: f, right: `${10 + i * 8}%` }}
                          />
                        ))}
                      </span>
                      <span className="block px-2 py-1.5">
                        <span className="block font-medium text-ink">{b.nombre}</span>
                        <span className="block text-muted">{b.nota}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
              <p className="mt-1.5 text-xs text-muted">Elige uno y ajusta los colores a tu gusto.</p>
            </fieldset>

            <fieldset className="space-y-2">
              <legend className="mb-2 text-sm font-medium">Colores</legend>
              <p className="-mt-1 mb-1 text-xs text-muted">
                Toca un color para cambiarlo: el autobús se actualiza al instante y nada se guarda hasta que pulses
                Guardar.
              </p>
              {COLORES.map((c) => (
                <FilaColor
                  key={c.key}
                  label={c.label}
                  value={String(borrador[c.key])}
                  abierto={abierto === c.key}
                  onToggle={() => alternar(c.key)}
                  onChange={(v) => set({ [c.key]: v } as Partial<EstiloBus>)}
                />
              ))}
            </fieldset>

            <fieldset>
              <legend className="mb-2 text-sm font-medium">Línea del costado</legend>
              <div role="group" className="inline-flex gap-1 rounded-lg bg-canvas p-1">
                {(
                  [
                    { id: "media", label: "A la cintura" },
                    { id: "alta", label: "Bajo las ventanas" },
                  ] as const
                ).map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    aria-pressed={borrador.linea_altura === o.id}
                    onClick={() => set({ linea_altura: o.id })}
                    className={`min-h-8 rounded-md px-3 text-sm font-medium ${
                      borrador.linea_altura === o.id ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"
                    }`}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
            </fieldset>

            <fieldset className="space-y-2">
              <legend className="mb-2 text-sm font-medium">Franjas traseras ({borrador.franjas.length}/3)</legend>
              {borrador.franjas.map((f, i) => (
                <FilaColor
                  key={i}
                  label={`Franja ${i + 1}`}
                  value={f}
                  abierto={abierto === `franja-${i}`}
                  onToggle={() => alternar(`franja-${i}`)}
                  onChange={(v) => set({ franjas: borrador.franjas.map((x, j) => (j === i ? v : x)) })}
                  onRemove={() => {
                    setAbierto(undefined);
                    set({ franjas: borrador.franjas.filter((_, j) => j !== i) });
                  }}
                />
              ))}
              {borrador.franjas.length < 3 && (
                <button
                  type="button"
                  onClick={() => set({ franjas: [...borrador.franjas, borrador.linea] })}
                  className="h-8 rounded-md px-2 text-sm font-medium text-accent hover:bg-accent-soft"
                >
                  + Agregar franja
                </button>
              )}
            </fieldset>

            <label className="flex cursor-pointer items-center gap-2.5 text-sm">
              <input
                type="checkbox"
                checked={borrador.escudo}
                onChange={(e) => set({ escudo: e.target.checked })}
                className="size-4 accent-[var(--color-accent)]"
              />
              Escudo de los Gatos Negros en los costados
            </label>
              </>
            )}
          </div>

          <div className="shrink-0 space-y-3 border-t border-line bg-surface p-4">
            {confirmar && (
              <div role="alertdialog" aria-labelledby={`${id}-c`} className="rounded-lg border border-warn/40 bg-warn-soft p-3">
                <p id={`${id}-c`} className="text-sm font-medium text-ink">
                  Tienes cambios sin guardar. ¿Salir y descartarlos?
                </p>
                <div className="mt-2 flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    autoFocus
                    onClick={() => setConfirmar(false)}
                    className="h-8 rounded-lg border border-line bg-surface px-3 text-sm font-medium hover:bg-canvas"
                  >
                    Seguir editando
                  </button>
                  <button
                    type="button"
                    onClick={onClose}
                    className="h-8 rounded-lg bg-bad px-3 text-sm font-medium text-white hover:opacity-90"
                  >
                    Descartar cambios
                  </button>
                </div>
              </div>
            )}
            {guardado?.actualizado_por && guardado.estilo && (
              <p className="text-xs text-muted">
                Último cambio por <strong className="text-ink">{guardado.actualizado_por}</strong>
                {guardado.actualizado_en && ` el ${fecha(guardado.actualizado_en)}`}
              </p>
            )}
            {error && (
              <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">
                {error}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => void ejecutar(null)}
                disabled={guardando || !guardado?.estilo}
                title={alcance === "bus" ? "La unidad vuelve al estilo de su empresa" : "La empresa vuelve al estilo predeterminado"}
                className="h-9 rounded-lg px-3 text-sm font-medium text-accent hover:bg-accent-soft disabled:opacity-40"
              >
                {alcance === "bus" ? "Usar el de la empresa" : "Restablecer"}
              </button>
              <span className="flex gap-2">
                <button type="button" onClick={onClose} className="h-9 rounded-lg border border-line px-3 text-sm font-medium hover:bg-canvas">
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={guardando || !valido}
                  className="h-9 rounded-lg bg-accent px-4 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  {guardando ? "Guardando…" : "Guardar"}
                </button>
              </span>
            </div>
          </div>
        </form>
      </div>
    </dialog>
  );
}

// ---------------------------------------------------------------- Selector de color en línea
// Se despliega dentro del panel (no encima del autobús, como el selector del sistema) y cada cambio se ve
// al instante en la vista previa.

/** Colores sugeridos: los de las tres libreas y una gama para combinar. */
const SUGERIDOS = [
  "#c9b27c", "#b59c66", "#d3bd88", "#15171a", "#dfe3e8", "#1e3a78", "#c8102e", "#3f74d6",
  "#8db0ec", "#f1f3f5", "#3b424c", "#0b6b7d", "#ffffff", "#9aa1ab", "#2a2f36", "#000000",
  "#e63946", "#f4a261", "#e9c46a", "#2a9d8f", "#22c55e", "#0ea5e9", "#6250d6", "#e87ba4",
];

function hexAHsl(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, Math.round(l * 100)];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [Math.round(h * 60), Math.round(s * 100), Math.round(l * 100)];
}

function hslAHex(h: number, s: number, l: number): string {
  const sat = s / 100;
  const lum = l / 100;
  const a = sat * Math.min(lum, 1 - lum);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = lum - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(c * 255).toString(16).padStart(2, "0");
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

function FilaColor({
  label,
  value,
  abierto,
  onToggle,
  onChange,
  onRemove,
}: {
  label: string;
  value: string;
  abierto: boolean;
  onToggle: () => void;
  onChange: (v: string) => void;
  onRemove?: () => void;
}) {
  const id = useId();
  const [texto, setTexto] = useState(value);
  useEffect(() => setTexto(value), [value]);
  const valido = HEX.test(texto);
  return (
    <div className={`rounded-lg ${abierto ? "bg-canvas p-2" : ""}`}>
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={abierto}
          aria-controls={`${id}-paleta`}
          aria-label={`${label}: ${abierto ? "cerrar" : "cambiar"} color`}
          className={`size-8 shrink-0 rounded-md border shadow-inner transition-shadow ${
            abierto ? "border-accent ring-2 ring-accent/40" : "border-line hover:ring-2 hover:ring-line"
          }`}
          style={{ background: HEX.test(value) ? value : "#000000" }}
        />
        <label htmlFor={id} className="min-w-0 flex-1 truncate text-sm">
          {label}
        </label>
        <input
          id={id}
          value={texto}
          maxLength={7}
          spellCheck={false}
          onChange={(e) => {
            const v = e.target.value.trim();
            setTexto(v);
            if (HEX.test(v)) onChange(v.toLowerCase());
          }}
          aria-invalid={!valido}
          className={`h-8 w-24 rounded-md border bg-surface px-2 font-mono text-xs uppercase ${valido ? "border-line" : "border-bad text-bad"}`}
        />
        {onRemove && (
          <button
            type="button"
            onClick={onRemove}
            aria-label={`Quitar ${label.toLowerCase()}`}
            className="grid size-8 shrink-0 place-items-center rounded-md text-muted hover:bg-surface hover:text-bad"
          >
            ×
          </button>
        )}
      </div>
      {abierto && <Paleta id={`${id}-paleta`} label={label} value={HEX.test(value) ? value : "#000000"} onChange={onChange} />}
    </div>
  );
}

function Paleta({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (v: string) => void }) {
  const [h, s, l] = hexAHsl(value);
  // El tono se recuerda aparte: con saturación 0 (grises) el color no lo conserva.
  const [tono, setTono] = useState(h);
  useEffect(() => {
    if (s > 0) setTono(h);
  }, [h, s]);
  const barra = "h-3 w-full cursor-pointer appearance-none rounded-full";
  return (
    <div id={id} role="group" aria-label={`Color de ${label.toLowerCase()}`} className="mt-2 space-y-3 px-1 pb-1">
      <div className="grid grid-cols-8 gap-1.5">
        {SUGERIDOS.map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => onChange(c)}
            aria-label={c}
            aria-pressed={c === value}
            className={`aspect-square rounded-md border transition-transform hover:scale-110 ${
              c === value ? "border-accent ring-2 ring-accent/50" : "border-line"
            }`}
            style={{ background: c }}
          />
        ))}
      </div>
      <label className="block text-xs text-muted">
        Tono
        <input
          type="range"
          min={0}
          max={359}
          value={tono}
          onChange={(e) => {
            const t = Number(e.target.value);
            setTono(t);
            onChange(hslAHex(t, s || 70, l === 0 || l === 100 ? 50 : l));
          }}
          className={`${barra} mt-1`}
          style={{ background: "linear-gradient(90deg,#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00)" }}
        />
      </label>
      <label className="block text-xs text-muted">
        Intensidad
        <input
          type="range"
          min={0}
          max={100}
          value={s}
          onChange={(e) => onChange(hslAHex(tono, Number(e.target.value), l))}
          className={`${barra} mt-1`}
          style={{ background: `linear-gradient(90deg,${hslAHex(tono, 0, l)},${hslAHex(tono, 100, l)})` }}
        />
      </label>
      <label className="block text-xs text-muted">
        Luz
        <input
          type="range"
          min={0}
          max={100}
          value={l}
          onChange={(e) => onChange(hslAHex(tono, s, Number(e.target.value)))}
          className={`${barra} mt-1`}
          style={{ background: `linear-gradient(90deg,#000,${hslAHex(tono, s, 50)},#fff)` }}
        />
      </label>
    </div>
  );
}
