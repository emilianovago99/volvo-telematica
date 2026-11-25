import type { ConnectionState } from "../hooks/useLiveTelemetry";
import { ROLE_NAMES, type User } from "../hooks/useSession";
import { formatRelativo } from "../lib/format";
import type { EmpresaVista } from "../lib/empresas";
import type { AlertEvent } from "../types/telemetry";
import { IconShield } from "./icons";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { LogoIcono } from "./Logo";
import { NotificationBell } from "./Notifications";
import { PushAjustes } from "./PushAjustes";
import { usePushNotificaciones } from "../hooks/usePushNotificaciones";

const CONN: Record<ConnectionState, { label: string; cls: string; dot: string }> = {
  en_linea: { label: "En línea", cls: "bg-ok-soft text-ok", dot: "bg-ok live-dot" },
  conectando: { label: "Conectando…", cls: "bg-warn-soft text-warn", dot: "bg-warn animate-pulse" },
  desconectado: { label: "Sin conexión", cls: "bg-bad-soft text-bad", dot: "bg-bad" },
};

/** Marca del producto: ícono (logo C, ruta circular) + "Linked Buses". */
export function Brand() {
  return (
    <span className="flex items-center gap-2.5">
      <LogoIcono width={32} height={32} className="shrink-0" />
      <span className="text-[17px] font-bold leading-tight tracking-tight">
        <span className="text-accent">Linked</span> <span className="text-ink">Buses</span>
      </span>
    </span>
  );
}

const initials = (name: string) =>
  name
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join("") || "?";

export function TopBar({
  user,
  onLogout,
  state,
  alerts,
  onOpenAlert,
  empresaDe,
  onPermisos,
  pushHabilitado = false,
  lastUpdate,
  now,
}: {
  user: User;
  onLogout: () => void;
  state: ConnectionState;
  alerts: AlertEvent[];
  onOpenAlert: (busId: string) => void;
  empresaDe?: (busId: string) => EmpresaVista | undefined;
  /** Abre "Permisos" (técnico y responsable). */
  onPermisos?: () => void;
  /** Ofrecer avisos del navegador (falso en modo demo: no hay backend). */
  pushHabilitado?: boolean;
  lastUpdate: string | undefined;
  now: number;
}) {
  const conn = CONN[state];
  const push = usePushNotificaciones(pushHabilitado);
  return (
    <header className="sticky top-0 z-40 border-b border-line/80 bg-surface/80 backdrop-blur-xl backdrop-saturate-150">
      {/* Filo de marca: azul rey → cielo (el "enlace" del logo) */}
      <span aria-hidden className="absolute inset-x-0 top-0 h-0.5 bg-linear-to-r from-accent via-sky to-accent opacity-80" />
      <div className="mx-auto flex h-16 max-w-7xl items-center gap-3 px-4 sm:gap-4 sm:px-6">
        <Brand />

        <div className="ml-auto flex items-center gap-2 sm:gap-4">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium max-sm:p-2 ${conn.cls}`}
            role="status"
            aria-live="polite"
            title={conn.label}
          >
            <span className={`size-1.5 rounded-full ${conn.dot}`} aria-hidden />
            {/* Móvil: solo el punto de color (el texto sigue para lectores de pantalla y en el title). */}
            <span className="max-sm:sr-only">{conn.label}</span>
            {lastUpdate && <span className="hidden font-normal opacity-80 md:inline">· {formatRelativo(lastUpdate, now)}</span>}
          </span>

          <NotificationBell
            usuario={user.username}
            alerts={alerts}
            onOpen={onOpenAlert}
            now={now}
            empresaDe={empresaDe}
            pie={<PushAjustes push={push} />}
          />

          <UserMenu user={user} onPermisos={onPermisos} />

          <button
            onClick={onLogout}
            className="h-9 rounded-xl border border-line bg-surface px-3 text-sm font-medium text-ink shadow-[var(--shadow-card)] transition-colors duration-200 hover:border-subtle/60 hover:bg-canvas"
          >
            Salir
          </button>
        </div>
      </div>
    </header>
  );
}

/**
 * Usuario: avatar, nombre y rol. Si puede administrar (técnico, responsable) es un botón que abre un menú
 * con "Permisos"; si no, solo muestra la identidad.
 */
function UserMenu({ user, onPermisos }: { user: User; onPermisos?: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const boton = useRef<HTMLButtonElement>(null);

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

  const identidad = (
    <>
      <span aria-hidden className="grid size-9 place-items-center rounded-full bg-linear-to-br from-accent to-sky-ink text-xs font-semibold text-white ring-2 ring-white shadow-[var(--shadow-card)]">
        {initials(user.username)}
      </span>
      <span className="hidden text-left leading-tight sm:block">
        <span className="block text-sm font-medium text-ink">{user.username}</span>
        <span className="block text-xs text-muted">{ROLE_NAMES[user.role]}</span>
      </span>
    </>
  );

  if (!onPermisos) return <div className="flex items-center gap-2.5">{identidad}</div>;

  return (
    <div ref={ref} className="relative">
      <button
        ref={boton}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Menú de ${user.username}`}
        className={`flex items-center gap-2.5 rounded-lg py-1 pl-1 pr-2 transition-colors duration-200 hover:bg-canvas ${open ? "bg-canvas" : ""}`}
      >
        {identidad}
        <span aria-hidden className={`text-xs text-subtle transition-transform duration-200 ${open ? "rotate-180" : ""}`}>▾</span>
      </button>

      <AnimatePresence>
      {open && (
        <motion.div
          role="menu"
          initial={{ opacity: 0, y: -6, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -4, transition: { duration: 0.12 } }}
          style={{ transformOrigin: "top right" }}
          className="fixed inset-x-4 top-[4.25rem] z-50 overflow-hidden rounded-2xl border border-line bg-surface py-1.5 shadow-[var(--shadow-float)] sm:absolute sm:inset-x-auto sm:right-0 sm:top-12 sm:w-72"
        >
          <p className="px-4 pb-2 pt-1.5 text-xs font-medium text-muted">Administración</p>
          <button
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onPermisos();
            }}
            className="flex w-full items-start gap-3 px-4 py-2.5 text-left transition-colors duration-150 hover:bg-canvas focus:bg-canvas"
          >
            <IconShield width={18} height={18} className="mt-0.5 shrink-0 text-accent" />
            <span>
              <span className="block text-sm font-medium text-ink">Permisos</span>
              <span className="block text-xs text-muted">
                {user.role === "tecnico"
                  ? "Qué ven y qué pueden hacer responsables y choferes"
                  : "Qué ven y qué pueden hacer los choferes de tu empresa"}
              </span>
            </span>
          </button>
        </motion.div>
      )}
      </AnimatePresence>
    </div>
  );
}
