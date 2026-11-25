import { useEffect, useId, useRef, useState } from "react";
import type { EstilosApi } from "../hooks/useEstilos";
import { useReducedMotion } from "../hooks/useReducedMotion";
import { estiloALibrea, estiloEfectivo, LIBREAS, libreaAEstilo, type LibreaId, type Modelo } from "../lib/flota";
import { ARTE_MAX_CHARS } from "../lib/validate";
import type { EstiloBus, EstiloLib, VersionEstilo } from "../types/telemetry";
import { BusTwin3D } from "./BusTwin3D";
import { LienzoArte } from "./LienzoArte";

type Alcance = "bus" | "empresa";
type Modo = { tipo: "biblioteca" } | { tipo: "editar"; id: number | null };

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



const ACCION_LABEL: Record<VersionEstilo["accion"], string> = {
  crear: "Creado",
  editar: "Editado",
  renombrar: "Renombrado",
  eliminar: "Eliminado",
  restaurar: "Restaurado",
};

const describirUso = (en: string[]) => {
  const u = en.filter((x) => x.startsWith("bus:")).length;
  const e = en.filter((x) => x.startsWith("empresa:")).length;
  const partes = [u ? `${u} ${u === 1 ? "unidad" : "unidades"}` : "", e ? `${e} ${e === 1 ? "empresa" : "empresas"}` : ""];
  return partes.filter(Boolean).join(" y ") || "sin usar";
};

/** Miniatura del estilo: pintura, línea, franjas y el arte encima. */
function Miniatura({ estilo, className = "h-12" }: { estilo: EstiloBus; className?: string }) {
  return (
    <span aria-hidden className={`relative block overflow-hidden ${className}`} style={{ background: estilo.alta }}>
      <span className="absolute inset-x-0 bottom-0 h-1/2" style={{ background: estilo.baja }} />
      <span
        className="absolute inset-x-0 h-[3px]"
        style={{ background: estilo.linea, bottom: estilo.linea_altura === "alta" ? "55%" : "48%" }}
      />
      {estilo.franjas.map((f, i) => (
        <span key={i} className="absolute bottom-0 h-full w-1.5 -skew-x-[30deg]" style={{ background: f, right: `${10 + i * 8}%` }} />
      ))}
      {estilo.arte && <img src={estilo.arte} alt="" className="absolute inset-0 size-full object-fill" />}
    </span>
  );
}

/**
 * Biblioteca de estilos del autobús: aplicar un estilo a la unidad o a toda la empresa, crear, editar,
 * renombrar, duplicar y eliminar estilos con nombre, y volver a versiones anteriores. Vista previa 3D en vivo.
 * El servidor valida todo (permisos por rol y empresa); aquí solo se ofrecen las acciones permitidas.
 */
export function EstilosDialog({
  busId,
  empresa,
  modelo,
  api,
  tecnico,
  onClose,
}: {
  busId: string;
  empresa: { id: string; nombre: string };
  modelo: Modelo;
  api: EstilosApi;
  /** Técnico: puede crear estilos para todas las empresas. */
  tecnico: boolean;
  onClose: () => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const reducedMotion = useReducedMotion();
  const { datos } = api;

  const efectivo = estiloEfectivo(datos, empresa.id, busId);
  const [alcance, setAlcance] = useState<Alcance>(efectivo.origen === "unidad" ? "bus" : "empresa");
  const ref = alcance === "bus" ? busId : empresa.id;
  const asignado = alcance === "bus" ? datos.asignaciones.buses[busId] : datos.asignaciones.empresas[empresa.id];
  const libAsignado = datos.biblioteca.find((e) => e.id === asignado);
  const disponibles = datos.biblioteca.filter((e) => e.empresa_id === null || e.empresa_id === empresa.id);

  const [modo, setModo] = useState<Modo>({ tipo: "biblioteca" });
  const [seleccion, setSeleccion] = useState<EstiloBus | null>(null); // vista previa en la biblioteca
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState<string>();
  const [aviso, setAviso] = useState<string>();
  const [eliminando, setEliminando] = useState<number>();
  const [confirmarCierre, setConfirmarCierre] = useState(false);

  // ---- Edición
  const [nombre, setNombre] = useState("");
  const nombreRef = useRef<HTMLInputElement>(null);
  const motivoId = useId();
  const [borrador, setBorrador] = useState<EstiloBus>(efectivo.estilo);
  const [inicial, setInicial] = useState<{ nombre: string; estilo: EstiloBus }>({ nombre: "", estilo: efectivo.estilo });
  const [paraTodas, setParaTodas] = useState(tecnico);
  const [aplicarAlCrear, setAplicarAlCrear] = useState(true);
  const [pestana, setPestana] = useState<"colores" | "arte">("colores");
  const [abierto, setAbierto] = useState<string>();
  const [versiones, setVersiones] = useState<VersionEstilo[]>();
  const editando = modo.tipo === "editar";
  const editandoLib = editando && modo.id !== null ? datos.biblioteca.find((e) => e.id === modo.id) : undefined;
  const hayCambios = editando && (nombre !== inicial.nombre || JSON.stringify(borrador) !== JSON.stringify(inicial.estilo));

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const ejecutar = async (f: () => Promise<unknown>, ok?: string) => {
    setOcupado(true);
    setError(undefined);
    setAviso(undefined);
    try {
      await f();
      if (ok) setAviso(ok);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo completar");
      return false;
    } finally {
      setOcupado(false);
    }
  };

  const abrirEditor = (lib: EstiloLib | null, estilo: EstiloBus, nombreInicial: string) => {
    setNombre(nombreInicial);
    setBorrador(estilo);
    setInicial({ nombre: nombreInicial, estilo });
    setPestana("colores");
    setAbierto(undefined);
    setVersiones(undefined);
    setError(undefined);
    setAviso(undefined);
    setModo({ tipo: "editar", id: lib?.id ?? null });
    if (lib && api.compartido) void api.versiones(lib.id).then(setVersiones).catch(() => setVersiones([]));
  };

  const volver = () => {
    setModo({ tipo: "biblioteca" });
    setConfirmarCierre(false);
  };

  const intentarCerrar = () => (hayCambios ? setConfirmarCierre(true) : onClose());

  const set = (patch: Partial<EstiloBus>) => setBorrador((b) => ({ ...b, ...patch }));
  const alternar = (k: string) => setAbierto((a) => (a === k ? undefined : k));
  const arteGrande = (borrador.arte?.length ?? 0) > ARTE_MAX_CHARS;
  // Qué impide guardar, dicho en palabras (el botón no se apaga en silencio: el nombre queda fuera de la vista).
  const colorMalo = COLORES.find((c) => !HEX.test(String(borrador[c.key])));
  const motivo = !nombre.trim()
    ? "Ponle un nombre al estilo."
    : colorMalo
      ? `El color de «${colorMalo.label}» no es válido (usa #RRGGBB).`
      : !borrador.franjas.every((f) => HEX.test(f))
        ? "Una franja trasera tiene un color no válido (usa #RRGGBB)."
        : arteGrande
          ? "El arte es muy pesado para guardarse."
          : undefined;
  const valido = motivo === undefined;

  const guardar = async (comoNuevo: boolean) => {
    if (!valido) {
      setError(motivo);
      if (!nombre.trim()) {
        nombreRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
        nombreRef.current?.focus({ preventScroll: true });
      }
      return;
    }
    if (modo.tipo === "editar" && modo.id !== null && !comoNuevo) {
      const cambio = {
        ...(nombre.trim() !== inicial.nombre ? { nombre: nombre.trim() } : {}),
        ...(JSON.stringify(borrador) !== JSON.stringify(inicial.estilo) ? { estilo: borrador } : {}),
      };
      if (!Object.keys(cambio).length) return volver();
      const idEditado = modo.id;
      if (await ejecutar(() => api.editar(idEditado, cambio), "Estilo guardado")) volver();
      return;
    }
    const ok = await ejecutar(async () => {
      const creado = await api.crear(nombre.trim(), borrador, tecnico ? (paraTodas ? null : empresa.id) : undefined);
      if (aplicarAlCrear) await api.asignar(alcance, ref, creado.id);
    }, aplicarAlCrear ? `Creado y aplicado a ${alcance === "bus" ? busId : empresa.nombre}` : "Estilo creado");
    if (ok) volver();
  };

  const vistaPrevia = editando ? borrador : (seleccion ?? efectivo.estilo);
  const tituloPreview = editando
    ? nombre.trim() || "Estilo nuevo"
    : alcance === "bus"
      ? busId
      : `Todas las unidades de ${empresa.nombre}`;

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      onCancel={(e) => {
        e.preventDefault();
        intentarCerrar();
      }}
      onClick={(e) => e.target === dialog.current && intentarCerrar()}
      aria-labelledby={`${id}-t`}
      className="m-auto h-[calc(100dvh-2rem)] max-h-[860px] w-[min(76rem,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-line bg-surface p-0 text-ink shadow-[0_16px_48px_rgb(16_24_40/0.2)] backdrop:bg-ink/30"
    >
      <div className="flex h-full flex-col lg:grid lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]">
        {/* Vista previa 3D */}
        <div className="relative h-56 shrink-0 bg-linear-to-b from-[#eef3fb] to-[#dce6f4] sm:h-72 lg:h-full">
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 p-4">
            <p className="text-xs font-medium text-muted">Vista previa</p>
            <p className="text-sm font-semibold text-ink">{tituloPreview}</p>
            <p className="mt-0.5 text-xs text-muted">Arrastra para girarlo · rueda para acercar</p>
          </div>
          <BusTwin3D
            estados={{}}
            view="exterior"
            rotate={!reducedMotion}
            reducedMotion={reducedMotion}
            modelo={modelo}
            librea={estiloALibrea(vistaPrevia)}
            className="h-full w-full"
            distancia={1.6}
            wheelZoom
          />
        </div>

        <div className="flex min-h-0 flex-1 flex-col">
          {modo.tipo === "biblioteca" ? (
            <>
              <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-6">
                <div>
                  <h2 id={`${id}-t`} className="text-lg font-semibold tracking-tight">Estilos</h2>
                  <p className="mt-1 text-sm text-muted">
                    {api.compartido
                      ? "Elige un estilo de la biblioteca o crea uno. Los cambios se ven para todos."
                      : "Modo demo: los estilos duran solo esta sesión."}
                  </p>
                </div>

                <fieldset>
                  <legend className="mb-2 text-sm font-medium">Aplicar a</legend>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {(
                      [
                        { id: "bus", titulo: `Solo ${busId}`, nota: "Tiene prioridad sobre el de la empresa" },
                        { id: "empresa", titulo: `Toda ${empresa.nombre}`, nota: "Unidades sin estilo propio" },
                      ] as const
                    ).map((o) => (
                      <label
                        key={o.id}
                        className={`cursor-pointer rounded-lg border p-3 text-sm transition-colors ${
                          alcance === o.id ? "border-accent bg-accent-soft" : "border-line hover:border-subtle"
                        }`}
                      >
                        <input type="radio" name={`${id}-alc`} className="sr-only" checked={alcance === o.id} onChange={() => setAlcance(o.id)} />
                        <span className="block font-medium">{o.titulo}</span>
                        <span className="block text-xs text-muted">{o.nota}</span>
                      </label>
                    ))}
                  </div>
                  <p className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                    <span>
                      Ahora usa:{" "}
                      <strong className="text-ink">
                        {libAsignado?.nombre ??
                          (alcance === "bus"
                            ? `el de ${empresa.nombre}${efectivo.origen === "empresa" ? ` (${efectivo.lib?.nombre})` : " (predeterminado)"}`
                            : "el predeterminado")}
                      </strong>
                    </span>
                    {asignado != null && (
                      <button
                        type="button"
                        disabled={ocupado}
                        onClick={() =>
                          void ejecutar(
                            () => api.asignar(alcance, ref, null),
                            alcance === "bus" ? `${busId} usa ahora el estilo de su empresa` : `${empresa.nombre} vuelve al predeterminado`,
                          )
                        }
                        className="font-medium text-accent hover:underline disabled:opacity-50"
                      >
                        {alcance === "bus" ? "Usar el de la empresa" : "Volver al predeterminado"}
                      </button>
                    )}
                  </p>
                </fieldset>

                <section>
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <h3 className="text-sm font-medium">Biblioteca ({disponibles.length})</h3>
                    <button
                      type="button"
                      onClick={() => abrirEditor(null, efectivo.estilo, "")}
                      className="h-8 rounded-lg bg-accent px-3 text-sm font-medium text-white hover:opacity-90"
                    >
                      + Nuevo estilo
                    </button>
                  </div>
                  {api.error && <p className="mb-2 rounded-lg bg-bad-soft px-3 py-2 text-xs text-bad">{api.error}</p>}
                  {disponibles.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-line p-4 text-center text-sm text-muted">
                      Aún no hay estilos. Crea uno o duplica un predeterminado.
                    </p>
                  ) : (
                    <ul className="grid gap-2 sm:grid-cols-2">
                      {disponibles.map((e) => (
                        <li key={e.id} className={`overflow-hidden rounded-lg border ${e.id === asignado ? "border-accent ring-2 ring-accent/30" : "border-line"}`}>
                          <button type="button" onClick={() => setSeleccion(e.estilo)} className="block w-full text-left" title="Ver en la vista previa">
                            <Miniatura estilo={e.estilo} />
                            <span className="block px-3 pt-2">
                              <span className="block truncate text-sm font-medium text-ink">{e.nombre}</span>
                              <span className="block truncate text-xs text-muted">
                                {e.empresa_id ? empresa.nombre : "Todas las empresas"} · {describirUso(e.en_uso)}
                              </span>
                            </span>
                          </button>
                          {eliminando === e.id ? (
                            <div className="m-2 rounded-md bg-bad-soft p-2 text-xs text-bad">
                              ¿Eliminar «{e.nombre}»?
                              {e.en_uso.length > 0 && ` Lo usan ${describirUso(e.en_uso)}: volverán a su estilo heredado.`}
                              <span className="mt-1.5 flex justify-end gap-1.5">
                                <button type="button" onClick={() => setEliminando(undefined)} className="h-7 rounded-md border border-line bg-surface px-2 font-medium text-ink">
                                  Cancelar
                                </button>
                                <button
                                  type="button"
                                  disabled={ocupado}
                                  onClick={() =>
                                    void ejecutar(() => api.eliminar(e.id), `«${e.nombre}» eliminado`).then(() => setEliminando(undefined))
                                  }
                                  className="h-7 rounded-md bg-bad px-2 font-medium text-white disabled:opacity-50"
                                >
                                  Eliminar
                                </button>
                              </span>
                            </div>
                          ) : (
                            <div className="flex flex-wrap gap-1 p-2">
                              <button
                                type="button"
                                disabled={ocupado || e.id === asignado}
                                onClick={() =>
                                  void ejecutar(() => api.asignar(alcance, ref, e.id), `«${e.nombre}» aplicado a ${alcance === "bus" ? busId : empresa.nombre}`)
                                }
                                className="h-7 rounded-md bg-accent px-2.5 text-xs font-medium text-white disabled:bg-chrome disabled:text-muted"
                              >
                                {e.id === asignado ? "En uso" : "Aplicar"}
                              </button>
                              {e.gestionable && (
                                <button type="button" onClick={() => abrirEditor(e, e.estilo, e.nombre)} className="h-7 rounded-md px-2 text-xs font-medium text-accent hover:bg-accent-soft">
                                  Editar
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => abrirEditor(null, e.estilo, `Copia de ${e.nombre}`.slice(0, 60))}
                                className="h-7 rounded-md px-2 text-xs font-medium text-accent hover:bg-accent-soft"
                              >
                                Duplicar
                              </button>
                              {e.gestionable && (
                                <button type="button" onClick={() => setEliminando(e.id)} className="ml-auto h-7 rounded-md px-2 text-xs font-medium text-bad hover:bg-bad-soft">
                                  Eliminar
                                </button>
                              )}
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                <section>
                  <h3 className="mb-2 text-sm font-medium">Predeterminados</h3>
                  <ul className="grid grid-cols-3 gap-2">
                    {BASES.map((b) => {
                      const est = libreaAEstilo(LIBREAS[b.id]);
                      return (
                        <li key={b.id} className="overflow-hidden rounded-lg border border-line text-xs">
                          <button type="button" onClick={() => setSeleccion(est)} className="block w-full text-left" title="Ver en la vista previa">
                            <Miniatura estilo={est} className="h-10" />
                            <span className="block px-2 pt-1.5 font-medium text-ink">{b.nombre}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => abrirEditor(null, est, `${b.nombre} personalizado`)}
                            className="m-1.5 h-7 rounded-md px-2 font-medium text-accent hover:bg-accent-soft"
                          >
                            Duplicar
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  <p className="mt-1.5 text-xs text-muted">Los predeterminados no se editan ni se borran: duplícalos para personalizarlos.</p>
                </section>
              </div>
              <div className="shrink-0 space-y-2 border-t border-line bg-surface p-4">
                {error && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">{error}</p>}
                {aviso && <p role="status" className="rounded-lg bg-ok-soft px-3 py-2 text-sm text-ok">{aviso}</p>}
                <div className="flex justify-end">
                  <button type="button" onClick={onClose} className="h-9 rounded-lg border border-line px-4 text-sm font-medium hover:bg-canvas">
                    Cerrar
                  </button>
                </div>
              </div>
            </>
          ) : (
            <form
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                void guardar(false);
              }}
              className="flex min-h-0 flex-1 flex-col"
            >
              <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-6">
                <div>
                  <button
                    type="button"
                    onClick={() => (hayCambios ? setConfirmarCierre(true) : volver())}
                    className="-ml-2 mb-1 inline-flex h-8 items-center gap-1 rounded-md px-2 text-sm font-medium text-accent hover:bg-accent-soft"
                  >
                    ← Biblioteca
                  </button>
                  <h2 id={`${id}-t`} className="text-lg font-semibold tracking-tight">
                    {modo.id === null ? "Nuevo estilo" : "Editar estilo"}
                  </h2>
                  {editandoLib && editandoLib.en_uso.length > 0 && (
                    <p className="mt-1 rounded-lg bg-accent-soft px-3 py-2 text-xs text-ink">
                      Lo usan {describirUso(editandoLib.en_uso)}: al guardar, el cambio se aplica a todas.
                    </p>
                  )}
                </div>

                <label className="block text-sm font-medium">
                  Nombre
                  <input
                    ref={nombreRef}
                    value={nombre}
                    maxLength={60}
                    onChange={(e) => {
                      setNombre(e.target.value);
                      if (e.target.value.trim()) setError(undefined);
                    }}
                    placeholder="Ej. Gatos Negros 2026"
                    required
                    className="mt-1 h-9 w-full rounded-md border border-line px-2 font-normal focus:border-accent"
                  />
                </label>

                {modo.id === null && (
                  <div className="space-y-2 text-sm">
                    {tecnico && (
                      <div role="group" aria-label="Disponible para" className="inline-flex gap-1 rounded-lg bg-canvas p-1">
                        {[
                          { v: true, label: "Todas las empresas" },
                          { v: false, label: `Solo ${empresa.nombre}` },
                        ].map((o) => (
                          <button
                            key={o.label}
                            type="button"
                            aria-pressed={paraTodas === o.v}
                            onClick={() => setParaTodas(o.v)}
                            className={`min-h-8 rounded-md px-3 font-medium ${paraTodas === o.v ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"}`}
                          >
                            {o.label}
                          </button>
                        ))}
                      </div>
                    )}
                    <label className="flex cursor-pointer items-center gap-2.5">
                      <input type="checkbox" checked={aplicarAlCrear} onChange={(e) => setAplicarAlCrear(e.target.checked)} className="size-4 accent-[var(--color-accent)]" />
                      Aplicarlo a {alcance === "bus" ? busId : `toda ${empresa.nombre}`} al crearlo
                    </label>
                  </div>
                )}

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
                  <LienzoArte
                    value={borrador.arte}
                    onChange={(arte) => set({ arte })}
                    modelo={modelo}
                    alta={borrador.alta}
                    baja={borrador.baja}
                    sugeridos={SUGERIDOS}
                  />
                ) : (
                  <>
                    <fieldset>
                      <legend className="mb-2 text-sm font-medium">Partir de</legend>
                      <div className="grid grid-cols-3 gap-2">
                        {BASES.map((b) => {
                          const est = libreaAEstilo(LIBREAS[b.id]);
                          return (
                            <button
                              key={b.id}
                              type="button"
                              onClick={() => setBorrador((x) => ({ ...est, arte: x.arte }))}
                              aria-pressed={borrador.base === b.id}
                              className={`overflow-hidden rounded-lg border text-left text-xs ${borrador.base === b.id ? "border-accent ring-2 ring-accent/30" : "border-line hover:border-subtle"}`}
                            >
                              <Miniatura estilo={est} className="h-8" />
                              <span className="block px-2 py-1.5 font-medium">{b.nombre}</span>
                            </button>
                          );
                        })}
                      </div>
                    </fieldset>

                    <fieldset className="space-y-2">
                      <legend className="mb-2 text-sm font-medium">Colores</legend>
                      <p className="-mt-1 mb-1 text-xs text-muted">Toca un color para cambiarlo: el autobús se actualiza al instante.</p>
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
                            className={`min-h-8 rounded-md px-3 text-sm font-medium ${borrador.linea_altura === o.id ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"}`}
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
                        <button type="button" onClick={() => set({ franjas: [...borrador.franjas, borrador.linea] })} className="h-8 rounded-md px-2 text-sm font-medium text-accent hover:bg-accent-soft">
                          + Agregar franja
                        </button>
                      )}
                    </fieldset>

                    <label className="flex cursor-pointer items-center gap-2.5 text-sm">
                      <input type="checkbox" checked={borrador.escudo} onChange={(e) => set({ escudo: e.target.checked })} className="size-4 accent-[var(--color-accent)]" />
                      Escudo de los Gatos Negros en los costados
                    </label>
                  </>
                )}

                {editandoLib && (
                  <section>
                    <h3 className="mb-2 text-sm font-medium">Versiones anteriores</h3>
                    {!api.compartido ? (
                      <p className="text-xs text-muted">No disponible en modo demo.</p>
                    ) : versiones === undefined ? (
                      <p className="text-xs text-muted">Cargando…</p>
                    ) : (
                      <ul className="divide-y divide-line rounded-lg border border-line">
                        {versiones.slice(0, 15).map((v, i) => (
                          <li key={v.id} className="flex items-center gap-3 px-3 py-2 text-xs">
                            <span aria-hidden className="flex h-5 w-8 shrink-0 overflow-hidden rounded">
                              <span className="flex-1" style={{ background: v.resumen.alta }} />
                              <span className="flex-1" style={{ background: v.resumen.baja }} />
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-ink">
                                {ACCION_LABEL[v.accion]} · {v.nombre}
                                {v.tiene_arte && " · con arte"}
                              </span>
                              <span className="block text-muted">
                                {v.cambiado_por}
                                {v.cambiado_en && ` · ${fecha(v.cambiado_en)}`}
                              </span>
                            </span>
                            {i === 0 ? (
                              <span className="text-muted">Actual</span>
                            ) : (
                              <button
                                type="button"
                                disabled={ocupado}
                                onClick={() =>
                                  void ejecutar(() => api.restaurar(editandoLib.id, v.id), "Versión restaurada").then((ok) => ok && volver())
                                }
                                className="h-7 rounded-md px-2 font-medium text-accent hover:bg-accent-soft disabled:opacity-50"
                              >
                                Restaurar
                              </button>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                )}
              </div>

              <div className="shrink-0 space-y-3 border-t border-line bg-surface p-4">
                {confirmarCierre && (
                  <div role="alertdialog" aria-labelledby={`${id}-c`} className="rounded-lg border border-warn/40 bg-warn-soft p-3">
                    <p id={`${id}-c`} className="text-sm font-medium text-ink">Tienes cambios sin guardar. ¿Descartarlos?</p>
                    <div className="mt-2 flex flex-wrap justify-end gap-2">
                      <button type="button" autoFocus onClick={() => setConfirmarCierre(false)} className="h-8 rounded-lg border border-line bg-surface px-3 text-sm font-medium hover:bg-canvas">
                        Seguir editando
                      </button>
                      <button type="button" onClick={onClose} className="h-8 rounded-lg border border-line bg-surface px-3 text-sm font-medium hover:bg-canvas">
                        Cerrar sin guardar
                      </button>
                      <button type="button" onClick={volver} className="h-8 rounded-lg bg-bad px-3 text-sm font-medium text-white hover:opacity-90">
                        Descartar y volver
                      </button>
                    </div>
                  </div>
                )}
                {error && <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">{error}</p>}
                {motivo && !error && (
                  <p id={motivoId} className="rounded-lg bg-warn-soft px-3 py-2 text-xs text-warn">
                    {motivo}
                  </p>
                )}
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <button type="button" onClick={() => (hayCambios ? setConfirmarCierre(true) : volver())} className="h-9 rounded-lg border border-line px-3 text-sm font-medium hover:bg-canvas">
                    Cancelar
                  </button>
                  {modo.id !== null && (
                    <button
                      type="button"
                      disabled={ocupado || !valido || nombre.trim().toLowerCase() === inicial.nombre.toLowerCase()}
                      title="Cambia el nombre para guardarlo como un estilo nuevo"
                      onClick={() => void guardar(true)}
                      className="h-9 rounded-lg border border-accent px-3 text-sm font-medium text-accent hover:bg-accent-soft disabled:opacity-40"
                    >
                      Guardar como nuevo
                    </button>
                  )}
                  <button type="submit" disabled={ocupado} aria-describedby={motivo ? motivoId : undefined} className="h-9 rounded-lg bg-accent px-4 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50">
                    {ocupado ? "Guardando…" : modo.id === null ? "Crear estilo" : "Guardar"}
                  </button>
                </div>
              </div>
            </form>
          )}
        </div>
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
  "#8db0ec", "#f1f3f5", "#3b424c", "#1d4ed8", "#ffffff", "#9aa1ab", "#2a2f36", "#000000",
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
