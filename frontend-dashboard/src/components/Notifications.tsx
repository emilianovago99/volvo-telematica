import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { formatHora, formatRelativo } from "../lib/format";
import type { AlertEvent } from "../types/telemetry";
import type { EmpresaVista } from "../lib/empresas";
import { SeverityIcon } from "./AlertList";
import { EmpresaTag } from "./EmpresaSwitcher";
import { IconBell, IconShield } from "./icons";

const alertKey = (a: AlertEvent) => `${a.bus_id}#${a.seq}#${a.tipo}`;
const MAX_PANEL = 50;
const TOAST_MS = 7000;
const MAX_TOASTS = 3;

/** Fecha de la última alerta vista, por usuario (preferencia local; si el almacenamiento falla, se ignora). */
function useUltimaVista(usuario: string) {
  const key = `volvo.alertas.vistas.${usuario}`;
  const [vista, setVista] = useState(() => {
    try {
      return Number(localStorage.getItem(key)) || 0;
    } catch {
      return 0;
    }
  });
  const marcar = (ts: number) => {
    setVista(ts);
    try {
      localStorage.setItem(key, String(ts));
    } catch {
      /* sin almacenamiento: solo dura la sesión */
    }
  };
  return [vista, marcar] as const;
}

/**
 * Campana de notificaciones: alertas recientes (24 h + en vivo) con contador de no leídas.
 * Cada alerta abre su unidad. Se marca como leído al abrir el panel.
 */
export function NotificationBell({
  usuario,
  alerts,
  onOpen,
  now,
  empresaDe,
  pie,
}: {
  usuario: string;
  alerts: AlertEvent[];
  onOpen: (busId: string) => void;
  now: number;
  empresaDe?: (busId: string) => EmpresaVista | undefined;
  /** Contenido al pie del panel (p. ej. activar avisos del navegador). */
  pie?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [vista, marcar] = useUltimaVista(usuario);
  const ref = useRef<HTMLDivElement>(null);
  const boton = useRef<HTMLButtonElement>(null);

  // La campana muestra solo las últimas 24 h (el panel recibe hasta 7 días para las gráficas).
  alerts = alerts.filter((a) => Date.parse(a.creada_en) >= now - 86_400_000);
  const noLeidas = alerts.filter((a) => Date.parse(a.creada_en) > vista).length;
  const masReciente = alerts.reduce((m, a) => Math.max(m, Date.parse(a.creada_en)), 0);

  // Mientras el panel está abierto, lo que llega en vivo también cuenta como visto.
  useEffect(() => {
    if (open && masReciente > vista) marcar(masReciente);
  }, [open, masReciente]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        boton.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const etiqueta = noLeidas > 0 ? `${noLeidas} alertas sin leer` : "Notificaciones, sin alertas nuevas";

  return (
    <div ref={ref} className="relative">
      <button
        ref={boton}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={etiqueta}
        title={etiqueta}
        className={`relative grid size-9 place-items-center rounded-lg transition-colors duration-200 hover:bg-canvas ${
          open ? "bg-canvas text-ink" : "text-muted"
        }`}
      >
        <IconBell width={20} height={20} />
        {noLeidas > 0 && (
          <span
            aria-hidden
            className="tabular absolute -right-0.5 -top-0.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-bad px-1 text-[11px] font-semibold leading-none text-white ring-2 ring-surface"
          >
            {noLeidas > 99 ? "99+" : noLeidas}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Notificaciones"
          // Móvil: a todo el ancho bajo la barra (anclado a la campana se salía por la izquierda: la campana no
          // está en el borde). Desde sm: desplegable bajo la campana.
          className="fixed inset-x-4 top-[4.25rem] z-50 overflow-hidden rounded-xl border border-line bg-surface sm:absolute sm:inset-x-auto sm:right-0 sm:top-11 sm:w-96 shadow-[0_12px_32px_rgb(16_24_40/0.14)]"
        >
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <p className="text-sm font-semibold text-ink">Notificaciones</p>
            <span className="text-xs text-muted">últimas 24 h</span>
          </div>
          {alerts.length === 0 ? (
            <p className="flex items-center gap-2 px-4 py-6 text-sm text-muted">
              <IconShield className="text-ok" /> Sin alertas.
            </p>
          ) : (
            <ul className="max-h-[min(26rem,60dvh)] divide-y divide-line overflow-y-auto overscroll-contain">
              {alerts.slice(0, MAX_PANEL).map((a) => (
                <li key={alertKey(a)}>
                  <button
                    onClick={() => {
                      setOpen(false);
                      onOpen(a.bus_id);
                    }}
                    className="flex w-full items-start gap-3 px-4 py-3 text-left transition-colors duration-150 hover:bg-canvas"
                  >
                    <span className="mt-0.5">
                      <SeverityIcon severidad={a.severidad} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium text-ink">{a.mensaje}</span>
                      <UnidadLinea bus={a.bus_id} empresa={empresaDe?.(a.bus_id)} />
                    </span>
                    <time className="shrink-0 text-xs text-muted" dateTime={a.creada_en} title={formatHora(a.creada_en)}>
                      {formatRelativo(a.creada_en, now)}
                    </time>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {pie}
        </div>
      )}
    </div>
  );
}

/**
 * Avisos emergentes para alertas que llegan EN VIVO (no las del historial cargado al entrar).
 * Se cierran solos a los 7 s; al hacer clic abren la unidad.
 */
export function AlertToasts({
  alerts,
  onOpen,
  empresaDe,
}: {
  alerts: AlertEvent[];
  onOpen: (busId: string) => void;
  empresaDe?: (busId: string) => EmpresaVista | undefined;
}) {
  const desde = useRef(Date.now());
  const vistas = useRef(new Set<string>());
  const [toasts, setToasts] = useState<AlertEvent[]>([]);
  const timers = useRef<number[]>([]);

  useEffect(() => () => timers.current.forEach((t) => window.clearTimeout(t)), []);

  useEffect(() => {
    const nuevas = alerts.filter((a) => {
      const k = alertKey(a);
      if (vistas.current.has(k)) return false;
      vistas.current.add(k);
      return Date.parse(a.creada_en) >= desde.current;
    });
    if (nuevas.length === 0) return;
    setToasts((t) => [...nuevas, ...t].slice(0, MAX_TOASTS));
    const ids = new Set(nuevas.map(alertKey));
    // Un temporizador por lote; no se cancela si llegan más alertas antes de que venza.
    timers.current.push(window.setTimeout(() => setToasts((t) => t.filter((x) => !ids.has(alertKey(x)))), TOAST_MS));
  }, [alerts]);

  return (
    // Móvil: anclado a ambos lados (left + right). Un ancho con 100vw se retroalimentaba con el ancho de la página.
    <div className="pointer-events-none fixed inset-x-4 bottom-4 z-50 flex flex-col gap-2 sm:left-auto sm:w-[22rem]">
      <AnimatePresence initial={false}>
      {toasts.map((a) => (
        <motion.div
          key={alertKey(a)}
          layout
          initial={{ opacity: 0, y: 16, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, x: 24, transition: { duration: 0.15 } }}
          className="pointer-events-auto relative flex items-start gap-3 overflow-hidden rounded-2xl border border-line bg-surface/95 p-3 shadow-[var(--shadow-float)] backdrop-blur"
        >
          <span className="mt-0.5">
            <SeverityIcon severidad={a.severidad} />
          </span>
          <button
            onClick={() => {
              setToasts((t) => t.filter((x) => alertKey(x) !== alertKey(a)));
              onOpen(a.bus_id);
            }}
            className="min-w-0 flex-1 text-left"
          >
            <span className="block text-sm font-medium text-ink">{a.mensaje}</span>
            {a.bus_id ? (
              <UnidadLinea bus={a.bus_id} empresa={empresaDe?.(a.bus_id)} sufijo=" · ver unidad" />
            ) : (
              // Aviso sin unidad (ataque bloqueado): la unidad que trae el mensaje no es confiable.
              <span className="mt-1 block text-xs text-accent">Ciberseguridad · ver detalle</span>
            )}
          </button>
          <button
            onClick={() => setToasts((t) => t.filter((x) => alertKey(x) !== alertKey(a)))}
            aria-label="Cerrar aviso"
            className="-m-1 grid size-7 shrink-0 place-items-center rounded text-muted hover:bg-canvas hover:text-ink"
          >
            ×
          </button>
        </motion.div>
      ))}
      </AnimatePresence>
    </div>
  );
}

function UnidadLinea({ bus, empresa, sufijo = "" }: { bus: string; empresa?: EmpresaVista; sufijo?: string }) {
  return (
    <span className="mt-1 flex items-center gap-1.5 text-xs">
      {empresa && <EmpresaTag empresa={empresa} size="sm" />}
      <span className="tabular text-accent">
        {bus}
        {empresa ? ` · ${empresa.nombre}` : ""}
        {sufijo}
      </span>
    </span>
  );
}
