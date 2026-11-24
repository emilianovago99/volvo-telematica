import { useMemo, useState } from "react";
import { AlertList } from "./components/AlertList";
import { Count, Section } from "./components/Section";
import { SecurityLog } from "./components/SecurityLog";
import { SensorCards } from "./components/SensorCards";
import { Brand, TopBar } from "./components/TopBar";
import { TrendChart } from "./components/TrendChart";
import { TwinCard } from "./components/TwinCard";
import { UnitSwitcher, type UnitItem } from "./components/UnitSwitcher";
import { IconWarning } from "./components/icons";
import { useDemoTelemetry } from "./hooks/useDemoTelemetry";
import { useLiveTelemetry } from "./hooks/useLiveTelemetry";
import { useNow } from "./hooks/useNow";
import { useDemoSession, useSession, type SessionStatus, type User } from "./hooks/useSession";
import { formatHora, formatRelativo } from "./lib/format";
import { SENSORS, estadoSensor, estadoZona, puertaAbiertaSegundos, sensoresPresentes } from "./lib/sensors";
import type { TelemetryEvent } from "./types/telemetry";

// Modo demo solo en desarrollo (`npm run dev` → http://localhost:5173/?demo): datos simulados y
// sesión ficticia de técnico, sin backend ni Keycloak. En producción siempre sesión y datos reales.
const DEMO = import.meta.env.DEV && new URLSearchParams(location.search).has("demo");
const useTelemetry = DEMO ? useDemoTelemetry : useLiveTelemetry;
const useAuth = DEMO ? useDemoSession : useSession;

const TREND_WINDOW_MS = 30 * 60 * 1000;
/** Sin lecturas nuevas en este tiempo, los valores se marcan como "sin datos recientes" (no en vivo). */
const STALE_MS = 30_000;

function hayAtencion(history: TelemetryEvent[]): boolean {
  const s = history.at(-1)?.sensores;
  if (!s) return false;
  const puertaSeg = puertaAbiertaSegundos(history);
  return SENSORS.some((m) => estadoSensor(m.key, s, puertaSeg) === "atencion");
}

/**
 * Visibilidad por rol (grupos de Keycloak → backend-api/app/security/auth.py):
 *  - chofer:      estado de su unidad y alertas.
 *  - responsable: + tendencias.
 *  - tecnico:     + datos técnicos (códigos, secuencia) y bitácora de seguridad.
 */
function Dashboard({ user, onLogout }: { user: User; onLogout: () => void }) {
  const { state, telemetry, alerts, securityEvents, accepted } = useTelemetry();
  const now = useNow();
  const [selected, setSelected] = useState<string>();
  const tecnico = user.role === "tecnico";

  // Historial por unidad (ventana de tendencias).
  const porBus = useMemo(() => {
    const desde = Date.now() - TREND_WINDOW_MS;
    const map = new Map<string, TelemetryEvent[]>();
    for (const t of telemetry) {
      if (Date.parse(t.timestamp) < desde) continue;
      const list = map.get(t.bus_id) ?? [];
      list.push(t);
      map.set(t.bus_id, list);
    }
    return map;
  }, [telemetry]);

  // Las unidades asignadas aparecen aunque todavía no hayan enviado datos.
  const units = [...new Set([...user.buses, ...porBus.keys()])].sort().map((id): UnitItem => {
    const h = porBus.get(id) ?? [];
    const last = h.at(-1);
    return {
      id,
      status: !last ? "sin_datos" : hayAtencion(h) ? "atencion" : "normal",
      stale: !!last && now - Date.parse(last.received_at) > STALE_MS,
      ultima: last?.timestamp,
      alertas: alerts.filter((a) => a.bus_id === id).length,
      sensores: sensoresPresentes(last?.sensores).length,
    };
  });

  const busId = selected ?? units[0]?.id;
  const history = (busId && porBus.get(busId)) || [];
  const latest = history.at(-1);
  const s = latest?.sensores;
  const puertaSeg = puertaAbiertaSegundos(history);
  const busAlerts = alerts.filter((a) => a.bus_id === busId);
  const stale = units.find((u) => u.id === busId)?.stale ?? false;
  // Un único aviso para lectores de pantalla con la alerta más reciente (no un live region por fila).
  const ultimaAlerta = alerts[0];

  // Estado por zona del autobús; undefined si la unidad no tiene sensores en esa zona.
  const estados = {
    ac: s && estadoSensor("ac_temp_c", s),
    wc:
      s &&
      estadoZona([
        estadoSensor("wc_nivel_pct", s),
        estadoSensor("wc_puerta_abierta", s, puertaSeg),
        estadoSensor("wc_agua_pct", s),
      ]),
    luz: s && estadoSensor("luz_interior_lux", s),
  };


  return (
    <div className="min-h-screen">
      <a
        href="#contenido"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-surface focus:px-3 focus:py-2 focus:text-sm focus:shadow"
      >
        Saltar al contenido
      </a>
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {ultimaAlerta ? `Nueva alerta en ${ultimaAlerta.bus_id}: ${ultimaAlerta.mensaje}` : ""}
      </p>

      <TopBar
        user={user}
        onLogout={onLogout}
        state={state}
        alertCount={alerts.length}
        lastUpdate={telemetry.at(-1)?.received_at}
        now={now}
      />

      <main id="contenido" tabIndex={-1} className="mx-auto max-w-7xl space-y-6 px-4 py-6 outline-none sm:px-6 sm:py-8">
        <div className="space-y-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-ink">
              {user.role === "chofer" ? "Mi unidad" : "Unidades"}
            </h1>
            <p className="text-sm text-muted">Estado en vivo de los sistemas de carrocería.</p>
          </div>
          <UnitSwitcher units={units} selected={busId} onSelect={setSelected} now={now} />
        </div>

        {busId && (
          <>
            <div className="grid gap-6 lg:grid-cols-3">
              <div className="lg:col-span-2">
                <TwinCard busId={busId} sensores={s} estados={estados} />
              </div>

              <div className="space-y-4">
                <div className="flex items-baseline justify-between gap-2">
                  <h2 className="tabular text-[15px] font-semibold text-ink">{busId}</h2>
                  {latest && (
                    <span className="tabular text-xs text-muted">
                      Lectura {formatHora(latest.timestamp)}
                      {tecnico && ` · #${latest.seq}`}
                    </span>
                  )}
                </div>

                {stale && latest && (
                  <p className="flex items-center gap-2 rounded-lg bg-warn-soft px-3 py-2 text-sm font-medium text-warn">
                    <IconWarning width={16} height={16} className="shrink-0" />
                    Sin datos recientes · última lectura {formatRelativo(latest.timestamp, now)}
                  </p>
                )}
                {!latest && <p className="rounded-lg bg-canvas px-3 py-2 text-sm text-muted">Esperando datos de esta unidad…</p>}

                <SensorCards sensores={s} puertaSeg={puertaSeg} stale={stale} />
              </div>
            </div>

            <div className={`grid gap-6 ${user.role !== "chofer" ? "lg:grid-cols-5" : ""}`}>
              <Section
                title="Alertas"
                meta={busAlerts.length > 0 && <Count n={busAlerts.length} label="alertas" />}
                className={user.role !== "chofer" ? "lg:col-span-2" : ""}
              >
                <AlertList alerts={busAlerts} tecnico={tecnico} now={now} />
              </Section>

              {user.role !== "chofer" && (
                <Section title="Tendencias" meta={<span className="text-xs text-muted">últimos 30 min</span>} className="lg:col-span-3">
                  <TrendChart history={history} />
                </Section>
              )}
            </div>
          </>
        )}

        {/* El backend no difunde eventos de seguridad por /ws/live (pueden contener datos controlados
            por un atacante; ver backend-api/app/ws/manager.py). La sección solo aparece si llegan,
            p. ej. en modo demo o cuando exista un endpoint dedicado para técnicos. */}
        {tecnico && securityEvents.length > 0 && (
          <Section title="Ciberseguridad" meta={<span className="text-xs text-muted">mensajes rechazados por el servidor</span>}>
            <SecurityLog events={securityEvents} aceptados={accepted} />
          </Section>
        )}
      </main>
    </div>
  );
}

function Gate({ status }: { status: SessionStatus }) {
  return (
    <main className="grid min-h-screen place-items-center px-4">
      <div className="w-full max-w-sm rounded-2xl border border-line bg-surface p-8 shadow-[0_8px_24px_rgb(16_24_40/0.06)]">
        <Brand />
        <h1 className="mt-8 text-xl font-semibold tracking-tight">Inicia sesión</h1>

        {status === "loading" && <p className="mt-2 text-sm text-muted">Comprobando sesión…</p>}

        {status === "signed-out" && (
          <>
            <p className="mt-2 text-sm text-muted">Acceso para usuarios autorizados de la demostración.</p>
            <a
              href="/api/auth/login"
              className="mt-6 inline-flex h-11 w-full items-center justify-center rounded-lg bg-accent text-sm font-medium text-white transition-opacity duration-200 hover:opacity-90"
            >
              Continuar con la cuenta de la organización
            </a>
          </>
        )}

        {status === "error" && (
          <p role="alert" className="mt-2 text-sm text-bad">
            No fue posible consultar o cerrar la sesión. Recarga la página para reintentar.
          </p>
        )}
      </div>
    </main>
  );
}

export default function App() {
  const { user, status, logout } = useAuth();
  if (status === "ready" && user) return <Dashboard user={user} onLogout={() => void logout()} />;
  return <Gate status={status} />;
}
