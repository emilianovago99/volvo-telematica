import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { EmpresaEditor, EmpresaTag } from "./components/EmpresaSwitcher";
import { EstilosDialog } from "./components/EstilosDialog";
import { PermisosDialog } from "./components/PermisosDialog";
import { AuditLog } from "./components/AuditLog";
import { ultimoVehiculo } from "./components/dashboard/DatosCan";
import { horasDe, renderFlota, renderUnidad } from "./components/dashboard/paneles";
import { WidgetGrid } from "./components/dashboard/WidgetGrid";
import { AlertToasts } from "./components/Notifications";
import { SensorCards } from "./components/SensorCards";
import { Brand, TopBar } from "./components/TopBar";
import { TwinCard } from "./components/TwinCard";
import { UnitSwitcher, type UnitItem } from "./components/UnitSwitcher";
import { IconWarning } from "./components/icons";
import { useDemoTelemetry } from "./hooks/useDemoTelemetry";
import { useEstilos } from "./hooks/useEstilos";
import { useLayout } from "./hooks/useLayout";
import { useResumen, type Horas } from "./hooks/useResumen";
import { useIngenieria } from "./hooks/useIngenieria";
import { useVidaUtil } from "./hooks/useVidaUtil";
import { useLiveTelemetry } from "./hooks/useLiveTelemetry";
import { useNow } from "./hooks/useNow";
import { useDemoSession, useSession, type Empresa, type SessionStatus, type SignedOutReason, type User } from "./hooks/useSession";
import { useEmpresas } from "./lib/empresas";
import { libreaPara, modeloDe } from "./lib/flota";
import { pestanasDe, type PestanaId } from "./lib/layout";
import { avisoEnPantalla } from "./lib/alertFilters";
import { formatHora, formatRelativo, securityLabel } from "./lib/format";
import { SENSORS, estadoSensor, estadoZona, puertaAbiertaSegundos, sensoresPresentes } from "./lib/sensors";
import type { AlertEvent, TelemetryEvent } from "./types/telemetry";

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
 *  - chofer:      solo la unidad que opera: gemelo, sensores y alertas (sin pestañas).
 *  - responsable: operación de su empresa: qué unidades operan bien y cuáles requieren servicio.
 *  - tecnico:     confiabilidad del producto en todas las empresas (filtro por empresa): modelos,
 *                 componentes, unidades, ciberseguridad y auditoría.
 * Cada rol entra por capas (lib/layout.ts, PESTANAS): Inicio → pestañas por tema → detalle de unidad.
 */
/**
 * Navegación en la URL (#tab=<pestaña>&empresa=<id>&bus=<unidad>): "atrás" del navegador regresa a la pestaña
 * anterior. `empresa` es el filtro del técnico (sin él, todas las empresas). `bus` abre esa unidad: lo usan los
 * enlaces directos de los correos y de las notificaciones.
 */
function leerHash(): { tab?: string; empresa?: string; bus?: string } {
  const p = new URLSearchParams(location.hash.slice(1));
  return { tab: p.get("tab") ?? undefined, empresa: p.get("empresa") ?? undefined, bus: p.get("bus") ?? undefined };
}

function Dashboard({ user, onLogout }: { user: User; onLogout: () => void }) {
  const { state, telemetry, alerts, securityEvents, accepted, blocked, modelos, perfiles, setPerfil, remoto, estilosVersion } =
    useTelemetry(user);
  // Biblioteca de estilos del autobús (se recarga con el aviso en vivo del servidor).
  const estilosApi = useEstilos(remoto, estilosVersion, user.username);
  const now = useNow();
  const tecnico = user.role === "tecnico";
  const chofer = user.role === "chofer";
  const pestanas = pestanasDe(user.role);
  const [empresaSel, setEmpresaSel] = useState(() => (tecnico ? leerHash().empresa : undefined));
  const [tabSel, setTabSel] = useState(() => leerHash().tab);
  const [busSel, setBusSel] = useState<string | undefined>(() => leerHash().bus);
  const tituloRef = useRef<HTMLHeadingElement>(null);
  const pestana = pestanas.find((p) => p.id === tabSel) ?? pestanas[0];

  useEffect(() => {
    const onPop = () => {
      const h = leerHash();
      setTabSel(h.tab);
      if (tecnico) setEmpresaSel(h.empresa);
      if (h.bus) setBusSel(h.bus);
    };
    window.addEventListener("popstate", onPop);
    window.addEventListener("hashchange", onPop); // enlace de una notificación con la app ya abierta
    return () => {
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("hashchange", onPop);
    };
  }, [tecnico]);

  /** Cambia de pestaña y/o de filtro de empresa, y lo deja en el historial. */
  const navegar = (cambio: { tab?: PestanaId; empresa?: string | null; bus?: string }) => {
    const tab = cambio.tab ?? pestana?.id;
    const empresa = cambio.empresa === null ? undefined : (cambio.empresa ?? empresaSel);
    const hash = new URLSearchParams();
    if (tab) hash.set("tab", tab);
    if (tecnico && empresa) hash.set("empresa", empresa);
    window.history.pushState(null, "", location.pathname + location.search + (hash.toString() ? `#${hash}` : ""));
    if (cambio.tab && cambio.tab !== pestana?.id) {
      requestAnimationFrame(() => {
        window.scrollTo({ top: 0 });
        tituloRef.current?.focus({ preventScroll: true });
      });
    }
    setTabSel(tab);
    setEmpresaSel(empresa);
    if (cambio.bus !== undefined) setBusSel(cambio.bus);
  };

  // Backend anterior sin empresas: se agrupan todas las unidades asignadas en una sola.
  const empresasBase: Empresa[] = user.empresas?.length ? user.empresas : [{ id: "", nombre: "", buses: user.buses }];
  // Nombre visible, abreviatura y color de cada empresa (preferencia del usuario; lib/empresas.ts).
  const empresasApi = useEmpresas(user.username, empresasBase, {
    // Presentación compartida: solo técnicos la editan (el backend lo verifica). En demo, local.
    puedeEditar: !remoto || user.role === "tecnico",
    remoto: remoto ? { perfiles, aplicar: setPerfil } : undefined,
  });
  const empresas = empresasApi.empresas;
  const [editandoEmpresa, setEditandoEmpresa] = useState(false);
  const [permisosAbierto, setPermisosAbierto] = useState(false);
  const [estiloAbierto, setEstiloAbierto] = useState(false);
  // Estilo del autobús: técnico (cualquier empresa) y responsable (la suya). En demo, cualquiera.
  const puedeEstilo = !remoto || user.role === "tecnico" || user.role === "responsable";
  const empresaDe = (busId: string) => empresas.find((e) => e.buses.includes(busId));
  const modeloDeBus = (id: string) => modeloDe(id, modelos[id]);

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
        const m = modeloDeBus(id);
        return `${m.nombre.replace("Volvo ", "")} ${m.traccion} · ${m.pisos === 1 ? "1 piso" : "2 pisos"}`;
      })(),
      alertas: alerts.filter((a) => a.bus_id === id && Date.parse(a.creada_en) >= now - 86_400_000).length,
    };
  };

  // Las unidades asignadas aparecen aunque todavía no hayan enviado datos.
  const flota = empresas.map((e) => ({ empresa: e, units: [...e.buses].sort().map(unitItem) }));
  // Técnico: todas las empresas, o solo la filtrada. Responsable y chofer: la suya.
  const actual = tecnico ? flota.find((f) => f.empresa.id === empresaSel) : flota[0];
  const global = tecnico && !actual;
  const units = tecnico && !actual ? flota.flatMap((f) => f.units) : (actual?.units ?? []);

  /** Desde una alerta o una lista: abre la unidad en la pestaña Unidades. */
  const abrirUnidad = (id: string) => {
    // Técnico con un filtro que no incluye esa unidad: se quita el filtro.
    const fuera = tecnico && actual && !actual.empresa.buses.includes(id);
    navegar({ tab: chofer ? undefined : "unidades", bus: id, empresa: fuera ? null : undefined });
    requestAnimationFrame(() =>
      requestAnimationFrame(() => document.getElementById("detalle-unidad")?.scrollIntoView({ behavior: "smooth", block: "start" })),
    );
  };
  /** Lleva a la pestaña que contiene un widget. */
  const mostrar = (widgetId: string) => {
    const p = pestanas.find((x) => x.widgets.includes(widgetId));
    if (p && p.id !== pestana?.id) navegar({ tab: p.id });
  };

  // Detalle de la unidad: el chofer siempre; los demás, en la pestaña Unidades.
  const conDetalle = chofer || !!pestana?.unidad;
  const busId = units.some((u) => u.id === busSel) ? busSel : units[0]?.id;
  const history = (busId && porBus.get(busId)) || [];
  const latest = history.at(-1);
  const s = latest?.sensores;
  const puertaSeg = puertaAbiertaSegundos(history);
  const busAlerts = alerts.filter((a) => a.bus_id === busId);

  // ---- Paneles personalizables (lib/layout.ts)
  // Solo los paneles otorgados (permisos de vista); dentro de eso, cada usuario personaliza el suyo.
  const otorgados = user.permisos?.widgets;
  const puedeExportar = user.permisos?.exportar ?? true;
  const panelFlota = useLayout(user.username, user.role, "flota", undefined, otorgados);
  const panelUnidad = useLayout(user.username, user.role, "unidad", busId, otorgados);
  const enPestana = (id: string) => !!pestana?.widgets.includes(id);
  // Resúmenes históricos que piden los widgets visibles de la unidad (uno por periodo distinto).
  const visible = (id: string) => (conDetalle ? panelUnidad.items.find((i) => i.id === id && i.visible) : undefined);
  const horasPedidas = [...new Set(
    (["historico", "estadisticas", "cobertura"] as const).filter((id) => visible(id)).map((id) => horasDe(visible(id))),
  )];
  const local = useMemo(() => (DEMO && busId ? telemetry.filter((t) => t.bus_id === busId) : undefined), [telemetry, busId]);
  const r1 = useResumen(horasPedidas[0] ? busId : undefined, horasPedidas[0] ?? 24, local);
  const r2 = useResumen(horasPedidas[1] ? busId : undefined, horasPedidas[1] ?? 24, local);
  const r3 = useResumen(horasPedidas[2] ? busId : undefined, horasPedidas[2] ?? 24, local);
  const resumenPor = (h: Horas) => [r1, r2, r3][horasPedidas.indexOf(h)] ?? { data: null, cargando: true };
  const stale = units.find((u) => u.id === busId)?.stale ?? false;
  // Vida útil de sensores (Posventa): se consulta si su panel está a la vista o en Inicio (sensores por cambiar).
  const vidaActiva =
    panelFlota.items.some((i) => (i.id === "vida_util" || i.id === "vida_resumen") && i.visible && enPestana(i.id)) ||
    !!visible("desgaste") ||
    (!chofer && pestana?.id === "inicio");
  const avisoVida = alerts.find((a) => a.tipo.startsWith("vida_util_"));
  const vidaApi = useVidaUtil(
    remoto,
    vidaActiva,
    avisoVida && `${avisoVida.bus_id}#${avisoVida.tipo}#${avisoVida.creada_en}`,
    useMemo(() => [...new Set([...flota.flatMap((f) => f.units.map((u) => u.id)), ...units.map((u) => u.id)])].sort(), [flota, units]),
  );
  const registraCambios = user.role === "tecnico" || user.role === "responsable";
  // Vista Ingeniería (técnico): se analiza en el servidor solo si el panel está a la vista.
  const panelIng = enPestana("ingenieria") ? panelFlota.items.find((i) => i.id === "ingenieria" && i.visible) : undefined;
  const ingenieriaApi = useIngenieria(
    remoto,
    tecnico && !!panelIng,
    panelIng?.config.horas === "168" ? 168 : 24,
    useMemo(() => [...new Set(flota.flatMap((f) => f.units.map((u) => u.id)))].sort(), [flota]),
  );
  // Ventanas emergentes: solo lo que a ese rol le toca atender (mismo criterio que los avisos al celular).
  // Responsable: emergencias, operación y sin señal. Técnico: ataques bloqueados. Lo demás, en la campana.
  const toasts = useMemo(
    () =>
      tecnico
        ? securityEvents.map(
            (e): AlertEvent => ({
              bus_id: "",
              seq: Date.parse(e.ocurrido_en),
              tipo: `ataque_${e.tipo}`,
              severidad: "critica",
              mensaje: `Ataque bloqueado: ${securityLabel(e.tipo).toLowerCase()}`,
              creada_en: e.ocurrido_en,
            }),
          )
        : alerts.filter((a) => avisoEnPantalla(user.role, a)),
    [tecnico, securityEvents, alerts, user.role],
  );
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
  const fleetIds = new Set(units.map((u) => u.id));
  const fleetAlerts = alerts.filter((a) => fleetIds.has(a.bus_id));
  const nUnidades = `${units.length} ${units.length === 1 ? "unidad" : "unidades"}`;
  const titulo = chofer ? "Mi unidad" : tecnico ? (nombreEmpresa ?? "Flota Volvo") : nombreEmpresa || "Mis unidades";
  const subtitulo = chofer
    ? [busId, nombreEmpresa].filter(Boolean).join(" · ")
    : tecnico
      ? global
        ? `${empresas.length} ${empresas.length === 1 ? "empresa" : "empresas"} · ${nUnidades}`
        : nUnidades
      : nUnidades;

  const detalle = busId && (
    <div id="detalle-unidad" className="scroll-mt-32 space-y-6">
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <TwinCard
            busId={busId}
            sensores={s}
            vehiculo={ultimoVehiculo(history)?.v}
            estados={estados}
            modelo={modeloDeBus(busId)}
            librea={libreaPara(estilosApi.datos, empresaDe(busId)?.id, busId)}
            onEstilo={puedeEstilo && empresaDe(busId) ? () => setEstiloAbierto(true) : undefined}
            lectura={latest ? { seq: latest.seq, recibida: latest.received_at } : undefined}
            stale={stale}
          />
        </div>

        <div className="space-y-4">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="tabular text-lg font-semibold tracking-tight text-ink">{busId}</h2>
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

      <WidgetGrid
        layout={panelUnidad}
        unidad={busId}
        titulo={<h2 className="text-[15px] font-semibold text-ink">Detalle de {busId}</h2>}
        render={(item) =>
          renderUnidad(item, {
            layout: panelUnidad,
            busId,
            alerts: busAlerts,
            history,
            now,
            tecnico,
            resumen: resumenPor,
            exportar: puedeExportar,
            empresa: empresaDe(busId)?.nombre ?? "",
            vida: vidaApi,
            registraCambios,
          })
        }
      />
    </div>
  );

  // La bitácora de ciberseguridad solo la ve el técnico: el backend envía esos eventos únicamente a ese rol
  // (contienen datos controlados por un atacante; se muestran escapados).
  const panelesFlota = pestana && pestana.widgets.length > 0 && (
    <WidgetGrid
      layout={panelFlota}
      solo={pestana.widgets}
      titulo={
        pestana.id === "inicio" ? undefined : (
          <h2 className="text-lg font-semibold tracking-tight text-ink">
            {pestana.unidad ? "Todas las unidades" : pestana.label}
          </h2>
        )
      }
      render={(item) =>
        renderFlota(item, {
          layout: panelFlota,
          units,
          alerts: fleetAlerts,
          porBus,
          now,
          tecnico,
          global,
          empresas: global ? empresas : actual ? [actual.empresa] : [],
          empresaDe,
          onOpen: abrirUnidad,
          onOpenEmpresa: (id) => navegar({ empresa: id }),
          exportar: puedeExportar,
          seguridad: { events: securityEvents, aceptados: accepted, bloqueados: blocked },
          vida: vidaApi,
          registraCambios,
          ingenieria: ingenieriaApi,
          modeloDe: modeloDeBus,
          onTab: (id) => navegar({ tab: id }),
          mostrar,
          empresaFiltro: actual?.empresa.id ? actual.empresa : undefined,
        })
      }
    />
  );

  return (
    <div className="min-h-dvh">
      {/* Sin cambiar el hash: el hash guarda la pestaña y el filtro. */}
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
        alerts={alerts}
        onOpenAlert={abrirUnidad}
        empresaDe={empresaDe}
        onPermisos={remoto && user.otorga?.length ? () => setPermisosAbierto(true) : undefined}
        pushHabilitado={remoto}
        lastUpdate={telemetry.at(-1)?.received_at}
        now={now}
      />

      <AlertToasts alerts={toasts} onOpen={(bus) => (bus ? abrirUnidad(bus) : navegar({ tab: "seguridad" }))} empresaDe={empresaDe} />
      {estiloAbierto && busId && empresaDe(busId) && (
        <EstilosDialog
          busId={busId}
          empresa={{ id: empresaDe(busId)!.id, nombre: empresaDe(busId)!.nombre }}
          modelo={modeloDeBus(busId)}
          api={estilosApi}
          tecnico={tecnico || !remoto}
          onClose={() => setEstiloAbierto(false)}
        />
      )}
      {permisosAbierto && (
        <PermisosDialog
          onClose={() => setPermisosAbierto(false)}
          nombreEmpresa={(id) => empresas.find((e) => e.id === id)?.nombre ?? id}
        />
      )}

      <main id="contenido" tabIndex={-1} className="mx-auto max-w-7xl space-y-6 px-4 py-6 outline-none sm:px-6 sm:py-8">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              {tecnico && actual && <EmpresaTag empresa={actual.empresa} />}
              <h1 ref={tituloRef} tabIndex={-1} className="text-[26px] font-bold leading-tight tracking-tight text-ink outline-none">
                {titulo}
              </h1>
              {empresasApi.puedeEditar && !chofer && actual?.empresa.id && (
                <button
                  onClick={() => setEditandoEmpresa(true)}
                  aria-label={`Personalizar ${actual.empresa.nombre}`}
                  title="Nombre visible y color de la empresa"
                  className="grid size-8 place-items-center rounded-md text-subtle transition-colors hover:bg-chrome hover:text-ink"
                >
                  ✎
                </button>
              )}
            </div>
            {editandoEmpresa && actual && (
              <EmpresaEditor empresa={actual.empresa} api={empresasApi} onClose={() => setEditandoEmpresa(false)} />
            )}
            <p className="tabular mt-1 text-sm text-muted">
              {subtitulo ? `${subtitulo} · ` : ""}
              {tecnico ? "Confiabilidad del producto en operación." : "Estado en vivo de los sistemas de carrocería."}
            </p>
          </div>

          {/* Técnico: la empresa es un filtro, no una capa. */}
          {tecnico && empresas.length > 1 && (
            <label className="flex items-center gap-2 text-sm text-muted">
              Empresa
              <select
                value={actual?.empresa.id ?? ""}
                onChange={(e) => navegar({ empresa: e.target.value || null, bus: "" })}
                className="h-10 rounded-xl border border-line bg-surface px-3 text-sm font-medium text-ink shadow-[var(--shadow-card)] transition-colors hover:border-subtle/60"
              >
                <option value="">Todas las empresas</option>
                {empresas.map((e) => (
                  <option key={e.id} value={e.id}>{e.nombre}</option>
                ))}
              </select>
            </label>
          )}
        </div>

        {pestanas.length > 0 && pestana && (
          <nav aria-label="Secciones" className="sticky top-16 z-30 -mx-4 overflow-x-auto bg-canvas/80 px-4 backdrop-blur-md sm:mx-0 sm:rounded-xl sm:px-0">
            <ul className="flex min-w-max gap-1 border-b border-line">
              {pestanas.map((p) => {
                const activa = p.id === pestana.id;
                return (
                  <li key={p.id} className="relative">
                    <button
                      onClick={() => navegar({ tab: p.id })}
                      aria-current={activa ? "page" : undefined}
                      className={`relative min-h-11 rounded-t-lg px-4 text-sm font-medium transition-colors duration-200 ${
                        activa ? "text-accent" : "text-muted hover:bg-chrome/50 hover:text-ink"
                      }`}
                    >
                      {p.label}
                    </button>
                    {activa && (
                      <motion.span
                        layoutId="tab-underline"
                        aria-hidden
                        className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-accent"
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          </nav>
        )}

        {/* Cambio de pestaña: el contenido entra con un leve desvanecido (sin salida, para no retrasar la vista). */}
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.div
            key={pestana?.id ?? "unidad"}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, transition: { duration: 0.08 } }}
            transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
            className="space-y-6"
          >
            {pestana?.id === "auditoria" ? (
              <AuditLog remoto={remoto} />
            ) : (
              <>
                {conDetalle && (
                  <div className="space-y-6">
                    {/* El chofer solo opera una unidad: no hay nada que elegir. */}
                    {!chofer && <UnitSwitcher units={units} selected={busId} onSelect={setBusSel} now={now} />}
                    {chofer && !busId && <p className="text-sm text-muted">Tu cuenta no tiene una unidad asignada.</p>}
                    {detalle}
                  </div>
                )}
                {panelesFlota}
              </>
            )}
          </motion.div>
        </AnimatePresence>
      </main>
    </div>
  );
}

/** Códigos fijos que el backend pone en /?error= cuando rechaza un inicio de sesión (api/auth.py). */
const LOGIN_ERRORS: Record<string, string> = {
  cancelado: "Se canceló el inicio de sesión.",
  sesion_vencida: "El inicio de sesión tardó demasiado o se abrió en otra pestaña. Vuelve a intentarlo.",
  sin_rol:
    "Tu cuenta no tiene un perfil en el sistema (técnico, responsable o chofer). Pide acceso a quien administra tu empresa.",
  sin_unidad:
    "Tu cuenta no tiene unidades asignadas. Si eres chofer, pide a tu responsable que te asigne un autobús.",
  no_autorizado: "No fue posible verificar tu cuenta. Vuelve a intentarlo; si sigue pasando, contacta a soporte.",
};

/** Lee y retira ?error= de la URL (para que recargar no repita el mensaje). Solo acepta códigos conocidos. */
function tomarErrorDeLogin(): string | undefined {
  const params = new URLSearchParams(location.search);
  const code = params.get("error");
  if (code === null) return undefined;
  params.delete("error");
  const query = params.toString();
  window.history.replaceState(null, "", location.pathname + (query ? `?${query}` : "") + location.hash);
  return LOGIN_ERRORS[code] ?? LOGIN_ERRORS.no_autorizado;
}

const LOGIN_URL = "/api/auth/login";
const DESTINO = "volvo.destino";

/** Guarda el enlace directo (#tab=…&bus=…) antes de ir a iniciar sesión: el regreso del login llega a "/". */
function guardarDestino() {
  try {
    if (location.hash.length > 1 && location.hash.length < 300) sessionStorage.setItem(DESTINO, location.hash);
  } catch {
    /* sin almacenamiento: se entra al inicio */
  }
}

/** Ya con sesión: vuelve al enlace que se abrió antes de iniciar sesión (una sola vez). */
function restaurarDestino() {
  try {
    const destino = sessionStorage.getItem(DESTINO);
    if (!destino) return;
    sessionStorage.removeItem(DESTINO);
    if (!location.hash && destino.startsWith("#")) window.history.replaceState(null, "", location.pathname + location.search + destino);
  } catch {
    /* sin almacenamiento */
  }
}

/**
 * Pantalla sin sesión. En la primera visita no se muestra: se va directo al formulario de Keycloak
 * (con nuestro tema). Solo aparece para explicar algo: un error al entrar, una sesión que expiró o
 * que el usuario cerró sesión (así "Salir" no lo regresa en automático al formulario).
 */
function Gate({ status, motivo }: { status: SessionStatus; motivo: SignedOutReason }) {
  const [error] = useState(tomarErrorDeLogin);
  const redirigir = status === "signed-out" && motivo === "inicial" && !error;

  useEffect(() => {
    if (redirigir) {
      guardarDestino();
      window.location.replace(LOGIN_URL);
    }
  }, [redirigir]);

  if (status === "loading" || redirigir) {
    return (
      <main className="grid min-h-dvh place-items-center px-4">
        <p className="flex items-center gap-3 text-sm text-muted" role="status">
          <Brand />
          <span className="sr-only">{redirigir ? "Abriendo el inicio de sesión…" : "Comprobando sesión…"}</span>
        </p>
      </main>
    );
  }

  const aviso =
    error ??
    (motivo === "expirada"
      ? "Tu sesión expiró por seguridad. Vuelve a entrar para continuar."
      : motivo === "cerrada"
        ? "Cerraste sesión correctamente."
        : undefined);

  return (
    <main className="grid min-h-dvh place-items-center px-4">
      <motion.div
        initial={{ opacity: 0, y: 12, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        className="w-full max-w-sm rounded-2xl border border-line bg-surface p-8 shadow-[var(--shadow-float)]"
      >
        <Brand />

        {status === "error" ? (
          <>
            <h1 className="mt-8 text-xl font-semibold tracking-tight">Sin conexión con el servidor</h1>
            <p role="alert" className="mt-2 text-sm text-bad">
              No fue posible consultar o cerrar la sesión. Recarga la página para reintentar.
            </p>
          </>
        ) : (
          <>
            <h1 className="mt-8 text-xl font-semibold tracking-tight">
              {error ? "No pudimos iniciar tu sesión" : motivo === "cerrada" ? "Hasta pronto" : "Inicia sesión"}
            </h1>
            {aviso && (
              <p
                role={error ? "alert" : "status"}
                className={`mt-3 flex gap-2 rounded-lg px-3 py-2.5 text-sm ${
                  error ? "bg-bad-soft text-bad" : "bg-canvas text-muted"
                }`}
              >
                {error && <IconWarning width={16} height={16} className="mt-0.5 shrink-0" />}
                {aviso}
              </p>
            )}
            <a
              href={LOGIN_URL}
              onClick={guardarDestino}
              className="mt-6 inline-flex h-11 w-full items-center justify-center rounded-lg bg-accent text-sm font-medium text-white transition-colors duration-200 hover:bg-accent-hover"
            >
              {error ? "Intentar de nuevo" : "Iniciar sesión"}
            </a>
          </>
        )}
      </motion.div>
    </main>
  );
}

export default function App() {
  const { user, status, motivo, logout } = useAuth();
  if (status === "ready" && user) {
    restaurarDestino(); // antes de montar el Dashboard: lee la pestaña y la unidad del hash al iniciar
    return <Dashboard user={user} onLogout={() => void logout()} />;
  }
  return <Gate status={status} motivo={motivo} />;
}
