import type { ConnectionState } from "../hooks/useLiveTelemetry";
import { ROLE_NAMES, type User } from "../hooks/useSession";
import { formatRelativo } from "../lib/format";
import { IconBell, IconBus } from "./icons";

const CONN: Record<ConnectionState, { label: string; cls: string; dot: string }> = {
  en_linea: { label: "En línea", cls: "bg-ok-soft text-ok", dot: "bg-ok" },
  conectando: { label: "Conectando…", cls: "bg-warn-soft text-warn", dot: "bg-warn animate-pulse" },
  desconectado: { label: "Sin conexión", cls: "bg-bad-soft text-bad", dot: "bg-bad" },
};

/** Marca propia del producto: isotipo + nombre. */
export function Brand() {
  return (
    <span className="flex items-center gap-2.5">
      <span aria-hidden className="grid size-8 place-items-center rounded-lg bg-accent text-white">
        <IconBus width={18} height={18} />
      </span>
      <span className="text-[15px] font-semibold leading-tight text-ink">
        Telemática <span className="hidden font-normal text-muted sm:inline">de carrocería</span>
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
  alertCount,
  lastUpdate,
  now,
}: {
  user: User;
  onLogout: () => void;
  state: ConnectionState;
  alertCount: number;
  lastUpdate: string | undefined;
  now: number;
}) {
  const conn = CONN[state];
  return (
    <header className="sticky top-0 z-40 border-b border-line bg-surface/90 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-7xl items-center gap-3 px-4 sm:gap-4 sm:px-6">
        <Brand />

        <div className="ml-auto flex items-center gap-2 sm:gap-4">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${conn.cls}`}
            role="status"
            aria-live="polite"
          >
            <span className={`size-1.5 rounded-full ${conn.dot}`} aria-hidden />
            {conn.label}
            {lastUpdate && <span className="hidden font-normal opacity-80 md:inline">· {formatRelativo(lastUpdate, now)}</span>}
          </span>

          <span className="relative grid size-9 place-items-center rounded-lg text-muted" title={`${alertCount} alertas en la sesión`}>
            <IconBell width={20} height={20} />
            {alertCount > 0 && (
              <span className="absolute right-1.5 top-1.5 size-2 rounded-full bg-bad ring-2 ring-surface" aria-hidden />
            )}
            <span className="sr-only">{alertCount} alertas en la sesión</span>
          </span>

          <div className="flex items-center gap-2.5">
            <span
              aria-hidden
              className="grid size-9 place-items-center rounded-full bg-accent-soft text-xs font-semibold text-accent"
            >
              {initials(user.username)}
            </span>
            <div className="hidden leading-tight sm:block">
              <p className="text-sm font-medium text-ink">{user.username}</p>
              <p className="text-xs text-muted">{ROLE_NAMES[user.role]}</p>
            </div>
          </div>

          <button
            onClick={onLogout}
            className="h-9 rounded-lg border border-line px-3 text-sm font-medium text-ink transition-colors duration-200 hover:bg-canvas"
          >
            Salir
          </button>
        </div>
      </div>
    </header>
  );
}
