import { useEffect, useMemo, useRef, useState } from "react";
import { AlertList } from "./components/AlertList";
import { EmpresaSwitcher, type EmpresaItem } from "./components/EmpresaSwitcher";
import { FleetLog } from "./components/FleetLog";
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
import { useDemoSession, useSession, type Empresa, type SessionStatus, type User } from "./hooks/useSession";
import { libreaDe, modeloDe } from "./lib/flota";
import { formatHora, formatRelativo } from "./lib/format";
import { SENSORS, estadoSensor, estadoZona, puertaAbiertaSegundos, sensoresPresentes } from "./lib/sensors";
import type { TelemetryEvent } from "./types/telemetry";

// Modo demo solo en desarrollo (`npm run dev` → http://localhost:5173/?demo): datos simulados y
// sesión ficticia (técnico por defecto; /?demo=responsable o /?demo=chofer), sin backend ni Keycloak.
// En producción siempre sesión y datos reales.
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
 * Visibilidad por rol (grupos de Keycloak → backend-api/app/security/auth.py; el backend solo envía
 * por /ws/live las unidades que el usuario puede ver):
 *  - chofer:      solo la unidad que opera: gemelo, sensores y alertas.
 *  - responsable: las unidades de su empresa + tendencias.
 *  - tecnico:     todas las empresas, bitácora general de todas las unidades, datos técnicos
 *                 (códigos, secuencia) y bitácora de ciberseguridad.
 */
/** Empresa abierta por el técnico, guardada en el hash (#empresa=<id>). */
const empresaEnUrl = () => new URLSearchParams(location.hash.slice(1)).get("empresa") ?? undefined;

function Dashboard({ user, onLogout }: { user: User; onLogout: () => void }) {
  const { state, telemetry, alerts, securityEvents, accepted } = useTelemetry();
  const now = useNow();
  const [empresaSel, setEmpresaSel] = useState(empresaEnUrl);
  const [busSel, setBusSel] = useState<string>();
  const tecnico = user.role === "tecnico";
  const chofer = user.role === "chofer";
  const tituloRef = useRef<HTMLHeadingElement>(null);

  // Técnico: la empresa abierta vive en el historial, así "atrás" del navegador regresa a Empresas.
  useEffect(() => {
    const onPop = () => {
      setEmpresaSel(empresaEnUrl());
      setBusSel(undefined);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // Backend anterior sin empresas: se agrupan todas las unidades asignadas en una sola.
  const empresas: Empresa[] = user.empresas?.length ? user.empresas : [{ id: "", nombre: "", buses: user.buses }];
  const empresaDe = (busId: string) => empresas.find((e) => e.buses.includes(busId));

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

  const unitItem = (id: string): UnitItem => {
    const h = porBus.get(id) ?? [];
    const last = h.at(-1);
    return {
      id,
      status: !last ? "sin_datos" : hayAtencion(h) ? "atencion" : "normal",
      stale: !!last && now - Date.parse(last.received_at) > STALE_MS,
      ultima: last?.timestamp,
      sensores: sensoresPresentes(last?.sensores).length,
      modelo: (() => {
        const m = modeloDe(id);
        return `${m.nombre.replace("Volvo ", "")} ${m.traccion} · ${m.pisos === 1 ? "1 piso" : "2 pisos"}`;
      })(),
      alertas: alerts.filter((a) => a.bus_id === id).length,
    };
  };

  // Las unidades asignadas aparecen aunque todavía no hayan enviado datos.
  const flota = empresas.map((e) => ({ empresa: e, units: [...e.buses].sort().map(unitItem) }));
  // Técnico: sin empresa elegida (o con una que no existe) se muestra la capa de Empresas.
  const actual = tecnico ? flota.find((f) => f.empresa.id === empresaSel) : flota[0];
  const enEmpresas = tecnico && !actual;
  const units = actual?.units ?? [];

  const resumen: EmpresaItem[] = flota.map(({ empresa, units: us }) => ({
    id: empresa.id,
    nombre: empresa.nombre,
    unidades: us.length,
    atencion: us.filter((u) => u.status === "atencion").length,
    sinDatos: us.filter((u) => u.status === "sin_datos" || u.stale).length,
    alertas: us.reduce((n, u) => n + u.alertas, 0),
  }));

  /** Cambia de capa (Empresas ⇄ unidades de una empresa) y lleva el foco al nuevo título. */
  const irA = (empresaId: string | undefined, busId?: string) => {
    const url = location.pathname + location.search + (empresaId ? `#empresa=${encodeURIComponent(empresaId)}` : "");
    window.history.pushState(null, "", url);
    setEmpresaSel(empresaId);
    setBusSel(busId);
    requestAnimationFrame(() => {
      window.scrollTo({ top: 0 });
      tituloRef.current?.focus({ preventScroll: true });
    });
  };
  /** Desde la bitácora general: abre la empresa de la unidad con esa unidad seleccionada. */
  const abrirUnidad = (busId: string) => irA(empresaDe(busId)?.id, busId);

  const busId = units.some((u) => u.id === busSel) ? busSel : units[0]?.id;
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

  const nombreEmpresa = actual?.empresa.nombre;
  const nUnidades = `${units.length} ${units.length === 1 ? "unidad" : "unidades"}`;
  const titulo = chofer ? "Mi unidad" : enEmpresas ? "Empresas" : tecnico ? nombreEmpresa : "Unidades";
  const subtitulo = chofer
    ? [busId, nombreEmpresa].filter(Boolean).join(" · ")
    : enEmpresas
      ? `${empresas.length} ${empresas.length === 1 ? "empresa" : "empresas"} · ${user.buses.length} unidades en total`
      : tecnico
        ? nUnidades
        : [nombreEmpresa, nUnidades].filter(Boolean).join(" · ");

  return (
    <div className="min-h-screen">
      {/* Sin cambiar el hash: el hash guarda la empresa abierta del técnico. */}
      <a
        href="#contenido"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("contenido")?.focus();
        }}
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
          {tecnico && !enEmpresas && (
            <nav aria-label="Ruta de navegación">
              <button
                onClick={() => irA(undefined)}
                className="-mx-2 inline-flex min-h-9 items-center gap-1 rounded-lg px-2 text-sm font-medium text-accent transition-colors duration-200 hover:bg-accent-soft"
              >
                <span aria-hidden>←</span> Empresas
              </button>
            </nav>
          )}
          <div>
            <h1 ref={tituloRef} tabIndex={-1} className="text-2xl font-semibold tracking-tight text-ink outline-none">
              {titulo}
            </h1>
            <p className="tabular text-sm text-muted">
              {subtitulo ? `${subtitulo} · ` : ""}Estado en vivo de los sistemas de carrocería.
            </p>
          </div>

          {enEmpresas && <EmpresaSwitcher empresas={resumen} onSelect={(id) => irA(id)} />}

          {/* El chofer solo opera una unidad: no hay nada que elegir. */}
          {!chofer && !enEmpresas && <UnitSwitcher units={units} selected={busId} onSelect={setBusSel} now={now} />}
          {chofer && !busId && <p className="text-sm text-muted">Tu cuenta no tiene una unidad asignada.</p>}
        </div>

        {busId && (
          <div className="space-y-6">
            <div className="grid gap-6 lg:grid-cols-3">
              <div className="lg:col-span-2">
                <TwinCard
                  busId={busId}
                  sensores={s}
                  estados={estados}
                  modelo={modeloDe(busId)}
                  librea={libreaDe(empresaDe(busId)?.id)}
                />
              </div>

              <div className="space-y-4">
                <div className="flex items-baseline justify-between gap-2">
                  <h2 className="tabular text-[15px] font-semibold text-ink">
                    {busId}
                  </h2>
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

            <div className={`grid gap-6 ${!chofer ? "lg:grid-cols-5" : ""}`}>
              <Section
                title="Alertas"
                meta={busAlerts.length > 0 && <Count n={busAlerts.length} label="alertas" />}
                className={!chofer ? "lg:col-span-2" : ""}
              >
                <AlertList alerts={busAlerts} tecnico={tecnico} now={now} />
              </Section>

              {!chofer && (
                <Section title="Tendencias" meta={<span className="text-xs text-muted">últimos 30 min</span>} className="lg:col-span-3">
                  <TrendChart history={history} />
                </Section>
              )}
            </div>
          </div>
        )}

        {enEmpresas && (
          <Section
            title="Bitácora general"
            meta={alerts.length > 0 && <Count n={alerts.length} label="alertas en todas las unidades" />}
            action={<span className="text-xs text-muted">todas las empresas y unidades · sesión actual</span>}
          >
            <FleetLog
              alerts={alerts}
              empresaDe={(id) => empresaDe(id)?.nombre || "—"}
              onOpen={abrirUnidad}
              now={now}
            />
          </Section>
        )}

        {/* El backend no difunde eventos de seguridad por /ws/live (pueden contener datos controlados
            por un atacante; ver backend-api/app/ws/manager.py). La sección solo aparece si llegan,
            p. ej. en modo demo o cuando exista un endpoint dedicado para técnicos. */}
        {enEmpresas && securityEvents.length > 0 && (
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
