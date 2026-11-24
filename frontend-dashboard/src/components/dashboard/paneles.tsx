// Contenido de cada widget de los paneles "flota" y "unidad" (catálogo en lib/layout.ts).
import type { LayoutApi } from "../../hooks/useLayout";
import { esHoras, type Horas, type Resumen } from "../../hooks/useResumen";
import {
  alertasCsv,
  descargar,
  esPeriodo,
  filtrarAlertas,
  filtroAConfig,
  filtroDesdeConfig,
  periodoLabel,
  type AlertFilter,
  type Periodo,
} from "../../lib/alertFilters";
import type { EmpresaVista } from "../../lib/empresas";
import type { WidgetItem } from "../../lib/layout";
import type { SensorKey } from "../../lib/sensors";
import type { AlertEvent, SecurityEvent, TelemetryEvent } from "../../types/telemetry";
import { AlertFilters } from "../AlertFilters";
import { AlertList } from "../AlertList";
import { FleetLog } from "../FleetLog";
import { Count } from "../Section";
import { SecurityLog } from "../SecurityLog";
import { TrendChart } from "../TrendChart";
import {
  AlertasPorTipo,
  AlertasTiempo,
  ComparativaEmpresas,
  Kpis,
  MatrizSensores,
  PERIODO_CORTO,
  PeriodoToggle,
  RankingUnidades,
  type UnidadResumen,
} from "./FleetWidgets";
import { Conectividad, Estadisticas, Historico, HORAS_OPCIONES, SelectorSensor, sensoresEn } from "./UnitWidgets";
import type { WidgetView } from "./WidgetGrid";

const periodoDe = (item: WidgetItem, def: Periodo): Periodo => (esPeriodo(item.config.periodo) ? item.config.periodo : def);
export const horasDe = (item: WidgetItem | undefined, def: Horas = 24): Horas =>
  item && esHoras(item.config.horas) ? (Number(item.config.horas) as Horas) : def;

const fechaArchivo = () => new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");

// ---------------------------------------------------------------- Flota

export interface FlotaCtx {
  layout: LayoutApi;
  units: UnidadResumen[];
  alerts: AlertEvent[];
  porBus: Map<string, TelemetryEvent[]>;
  now: number;
  tecnico: boolean;
  /** Vista de todas las empresas (la bitácora de ciberseguridad es global). */
  global: boolean;
  /** Empresas del alcance (con su personalización). */
  empresas: EmpresaVista[];
  empresaDe: (bus: string) => EmpresaVista | undefined;
  onOpen: (bus: string) => void;
  onOpenEmpresa: (empresaId: string) => void;
  /** Permiso de exportar CSV. */
  exportar: boolean;
  seguridad: { events: SecurityEvent[]; aceptados: number; bloqueados?: number };
}

/** Aplica un filtro a la bitácora (mostrándola si estaba oculta) y la lleva a la vista. */
export function filtrarBitacora(layout: LayoutApi, patch: Partial<AlertFilter>) {
  const actual = layout.items.find((i) => i.id === "bitacora");
  const f = { ...filtroDesdeConfig(actual?.config), ...patch };
  layout.setItems(layout.items.map((i) => (i.id === "bitacora" ? { ...i, visible: true, config: { ...i.config, ...filtroAConfig(f) } } : i)));
  requestAnimationFrame(() => document.getElementById("widget-bitacora")?.scrollIntoView({ behavior: "smooth", block: "start" }));
}

export function renderFlota(item: WidgetItem, c: FlotaCtx): WidgetView | null {
  const setPeriodo = (p: Periodo) => c.layout.setConfig(item.id, { periodo: p });
  switch (item.id) {
    case "kpis":
      return {
        body: (
          <Kpis
            units={c.units}
            alerts={c.alerts}
            now={c.now}
            bloqueados={c.tecnico && c.global ? c.seguridad.bloqueados : undefined}
            onFiltrar={(f) => filtrarBitacora(c.layout, { tipo: "", empresa: "", bus: "", texto: "", ...f })}
          />
        ),
      };
    case "empresas":
      if (!c.global || c.empresas.length < 2) return null;
      return {
        body: <ComparativaEmpresas empresas={c.empresas} units={c.units} alerts={c.alerts} now={c.now} onOpen={c.onOpenEmpresa} />,
      };
    case "alertas_tiempo": {
      const p = periodoDe(item, "24h");
      const varias = c.empresas.length > 1;
      const agrupar = varias && item.config.agrupar === "empresa" ? "empresa" : "severidad";
      return {
        meta: <span className="text-xs text-muted">{p === "7d" ? "por día" : "por hora"}</span>,
        action: (
          <div className="flex flex-wrap gap-2">
            {varias && (
              <PeriodoToggle
                label="Agrupar por"
                value={agrupar}
                options={[{ id: "severidad", label: "Severidad" }, { id: "empresa", label: "Empresa" }]}
                onChange={(v) => c.layout.setConfig(item.id, { agrupar: v })}
              />
            )}
            <PeriodoToggle value={p} options={PERIODO_CORTO} onChange={setPeriodo} />
          </div>
        ),
        body: (
          <AlertasTiempo alerts={c.alerts} periodo={p} now={c.now} agrupar={agrupar} empresas={c.empresas} empresaDe={c.empresaDe} />
        ),
      };
    }
    case "alertas_tipo": {
      const p = periodoDe(item, "7d");
      const sel = filtroDesdeConfig(c.layout.items.find((i) => i.id === "bitacora")?.config).tipo;
      return {
        action: <PeriodoToggle value={p} options={PERIODO_CORTO} onChange={setPeriodo} />,
        body: (
          <AlertasPorTipo
            alerts={c.alerts}
            periodo={p}
            now={c.now}
            seleccion={sel}
            onSelect={(tipo) => filtrarBitacora(c.layout, { tipo: tipo === sel ? "" : tipo, periodo: p })}
          />
        ),
      };
    }
    case "ranking": {
      const p = periodoDe(item, "7d");
      return {
        action: <PeriodoToggle value={p} options={PERIODO_CORTO} onChange={setPeriodo} />,
        body: <RankingUnidades alerts={c.alerts} periodo={p} now={c.now} onOpen={c.onOpen} empresaDe={c.empresaDe} />,
      };
    }
    case "matriz":
      return {
        meta: <span className="text-xs text-muted">en vivo</span>,
        body: <MatrizSensores units={c.units} porBus={c.porBus} onOpen={c.onOpen} empresaDe={c.empresaDe} />,
      };
    case "bitacora": {
      const f = filtroDesdeConfig(item.config);
      const empId = (bus: string) => c.empresaDe(bus)?.id;
      const rows = filtrarAlertas(c.alerts, f, c.now, empId);
      const nombre = (bus: string) => c.empresaDe(bus)?.nombre ?? "—";
      return {
        meta: rows.length > 0 && <Count n={rows.length} label="alertas" />,
        action: <span className="text-xs text-muted">{periodoLabel(f.periodo).toLowerCase()}</span>,
        body: (
          <>
            <AlertFilters
              value={f}
              onChange={(nf) => c.layout.setConfig(item.id, filtroAConfig(nf))}
              alerts={filtrarAlertas(c.alerts, { ...f, tipo: "", texto: "" }, c.now, empId)}
              unidades={c.units.map((u) => u.id)}
              empresas={c.empresas}
              total={rows.length}
              onExport={c.exportar ? () => descargar(`alertas-${fechaArchivo()}.csv`, alertasCsv(rows, nombre)) : undefined}
            />
            <FleetLog alerts={rows} empresaDe={c.empresaDe} onOpen={c.onOpen} now={c.now} />
          </>
        ),
      };
    }
    case "ciberseguridad":
      // Solo técnicos y en la vista global: el backend solo envía estos eventos a ese rol.
      if (!c.tecnico || !c.global) return null;
      return {
        meta: (
          <span className="text-xs text-muted">
            mensajes rechazados{c.seguridad.bloqueados !== undefined && " · últimas 24 h"}
          </span>
        ),
        body: <SecurityLog events={c.seguridad.events} aceptados={c.seguridad.aceptados} bloqueados={c.seguridad.bloqueados} />,
      };
    default:
      return null;
  }
}

// ---------------------------------------------------------------- Unidad

export interface UnidadCtx {
  layout: LayoutApi;
  busId: string;
  alerts: AlertEvent[];
  history: TelemetryEvent[];
  now: number;
  tecnico: boolean;
  /** Resúmenes por número de horas (ya pedidos en App con useResumen). */
  resumen: (h: Horas) => { data: Resumen | null; cargando: boolean };
  empresa: string;
  exportar: boolean;
}

export function renderUnidad(item: WidgetItem, c: UnidadCtx): WidgetView | null {
  const setHoras = (h: string) => c.layout.setConfig(item.id, { horas: h });
  switch (item.id) {
    case "alertas": {
      const f = filtroDesdeConfig(item.config);
      const rows = filtrarAlertas(c.alerts, f, c.now);
      return {
        meta: rows.length > 0 && <Count n={rows.length} label="alertas" />,
        body: (
          <>
            <AlertFilters
              value={f}
              onChange={(nf) => c.layout.setConfig(item.id, filtroAConfig({ ...nf, bus: "" }))}
              alerts={filtrarAlertas(c.alerts, { ...f, tipo: "", texto: "" }, c.now)}
              total={rows.length}
              onExport={
                c.exportar ? () => descargar(`alertas-${c.busId}-${fechaArchivo()}.csv`, alertasCsv(rows, () => c.empresa)) : undefined
              }
            />
            <AlertList alerts={rows} tecnico={c.tecnico} now={c.now} />
          </>
        ),
      };
    }
    case "tendencias":
      return { meta: <span className="text-xs text-muted">últimos 30 min</span>, body: <TrendChart history={c.history} /> };
    case "historico": {
      const h = horasDe(item);
      const r = c.resumen(h);
      const opciones = sensoresEn(r.data);
      const sensor = (opciones.find((m) => m.key === item.config.sensor) ?? opciones[0])?.key as SensorKey | undefined;
      return {
        action: (
          <div className="flex flex-wrap items-center gap-2">
            {sensor && (
              <SelectorSensor value={sensor} opciones={opciones} onChange={(k) => c.layout.setConfig(item.id, { sensor: k })} />
            )}
            <PeriodoToggle value={String(h)} options={HORAS_OPCIONES} onChange={setHoras} />
          </div>
        ),
        body: <Historico resumen={r.data} sensor={sensor} cargando={r.cargando} />,
      };
    }
    case "estadisticas": {
      const h = horasDe(item);
      const r = c.resumen(h);
      return {
        action: <PeriodoToggle value={String(h)} options={HORAS_OPCIONES} onChange={setHoras} />,
        body: <Estadisticas resumen={r.data} cargando={r.cargando} />,
      };
    }
    case "cobertura": {
      const h = horasDe(item);
      const r = c.resumen(h);
      return {
        action: <PeriodoToggle value={String(h)} options={HORAS_OPCIONES.filter((o) => o.id !== "1")} onChange={setHoras} />,
        body: <Conectividad resumen={r.data} cargando={r.cargando} />,
      };
    }
    default:
      return null;
  }
}
