import type { ReactNode } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { SEVERIDADES, periodoMs, tipoLabel, type AlertFilter, type Periodo } from "../../lib/alertFilters";
import { formatValor, puertaAbiertaSegundos, SENSORS, SEVERIDAD_LABEL, estadoSensor, tieneSensor } from "../../lib/sensors";
import type { AlertEvent, Severidad, TelemetryEvent } from "../../types/telemetry";
import type { EmpresaVista } from "../../lib/empresas";
import { SeverityIcon } from "../AlertList";
import { EmpresaTag } from "../EmpresaSwitcher";
import { IconShield } from "../icons";

// Literales (espejo de index.css): los atributos SVG de Recharts no siempre resuelven var().
const C = { line: "#e3e6ea", subtle: "#5f6774", surface: "#ffffff" };
/** Severidad = estado: usa los colores de estado reservados, siempre con ícono y etiqueta. */
export const SEV_COLOR: Record<Severidad, string> = { critica: "#b42318", advertencia: "#8a5700", info: "#1d4ed8" };
const AXIS = { fontSize: 12, fill: C.subtle };
const TOOLTIP = { border: `1px solid ${C.line}`, borderRadius: 6, fontSize: 12, boxShadow: "0 2px 8px rgb(0 0 0 / 0.06)" };

const enPeriodo = (alerts: AlertEvent[], ms: number, now: number) => alerts.filter((a) => Date.parse(a.creada_en) >= now - ms);

/** Control segmentado compacto para el periodo de un widget. */
export function PeriodoToggle<T extends string>({
  value,
  options,
  onChange,
  label = "Periodo",
}: {
  value: T;
  options: { id: T; label: string }[];
  onChange: (v: T) => void;
  label?: string;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex gap-0.5 rounded-md bg-canvas p-0.5">
      {options.map((o) => (
        <button
          key={o.id}
          aria-pressed={o.id === value}
          onClick={() => onChange(o.id)}
          className={`min-h-7 rounded px-2 text-xs font-medium transition-colors duration-200 ${
            o.id === value ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export const PERIODO_CORTO: { id: Periodo; label: string }[] = [
  { id: "24h", label: "24 h" },
  { id: "7d", label: "7 días" },
];

// ---------------------------------------------------------------- Indicadores

export interface UnidadResumen {
  id: string;
  status: "normal" | "atencion" | "sin_datos";
  stale: boolean;
  /** ISO de la última lectura. */
  ultima?: string;
}

export function Kpis({
  units,
  alerts,
  now,
  bloqueados,
  onFiltrar,
}: {
  units: UnidadResumen[];
  alerts: AlertEvent[];
  now: number;
  /** Mensajes bloqueados en 24 h (solo técnico). */
  bloqueados?: number;
  onFiltrar: (f: Partial<AlertFilter>) => void;
}) {
  const DIA = 86_400_000;
  const hoy = enPeriodo(alerts, DIA, now);
  const ayer = alerts.filter((a) => {
    const t = Date.parse(a.creada_en);
    return t >= now - 2 * DIA && t < now - DIA;
  });
  const criticas = hoy.filter((a) => a.severidad === "critica").length;
  const reportando = units.filter((u) => u.status !== "sin_datos" && !u.stale).length;
  const atencion = units.filter((u) => u.status === "atencion").length;
  const delta = hoy.length - ayer.length;

  const tiles: { label: string; valor: string | number; nota?: string; tono?: "bad" | "warn" | "ok"; onClick?: () => void }[] = [
    {
      label: "Unidades reportando",
      valor: `${reportando}/${units.length}`,
      nota: units.length - reportando > 0 ? `${units.length - reportando} sin datos recientes` : "todas en línea",
      tono: reportando === units.length ? "ok" : "warn",
    },
    { label: "En atención", valor: atencion, nota: "algún sensor fuera de rango", tono: atencion ? "warn" : undefined },
    {
      label: "Alertas 24 h",
      valor: hoy.length,
      nota: delta === 0 ? "igual que el día anterior" : `${delta > 0 ? "▲" : "▼"} ${Math.abs(delta)} vs. día anterior`,
      onClick: () => onFiltrar({ periodo: "24h", severidades: [] }),
    },
    {
      label: "Críticas 24 h",
      valor: criticas,
      nota: "extintor, salida de emergencia",
      tono: criticas ? "bad" : undefined,
      onClick: () => onFiltrar({ periodo: "24h", severidades: ["critica"] }),
    },
  ];
  if (bloqueados !== undefined) {
    tiles.push({ label: "Ataques bloqueados 24 h", valor: bloqueados, nota: "ver Ciberseguridad", tono: bloqueados ? "bad" : undefined });
  }

  const tono = { bad: "text-bad", warn: "text-warn", ok: "text-ok" } as const;
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
      {tiles.map((t) => {
        const contenido = (
          <>
            <dt className="text-xs font-medium text-muted">{t.label}</dt>
            <dd className={`tabular mt-1 text-2xl font-semibold tracking-tight ${t.tono ? tono[t.tono] : "text-ink"}`}>{t.valor}</dd>
            {t.nota && <dd className="mt-0.5 text-xs text-muted">{t.nota}</dd>}
          </>
        );
        return t.onClick ? (
          <button
            key={t.label}
            onClick={t.onClick}
            title="Ver en la bitácora"
            className="rounded-lg bg-canvas px-4 py-3 text-left transition-colors duration-200 hover:bg-chrome"
          >
            {contenido}
          </button>
        ) : (
          <div key={t.label} className="rounded-lg bg-canvas px-4 py-3">
            {contenido}
          </div>
        );
      })}
    </dl>
  );
}

// ---------------------------------------------------------------- Alertas en el tiempo

const horaFmt = new Intl.DateTimeFormat("es-MX", { hour: "2-digit", minute: "2-digit" });
const diaFmt = new Intl.DateTimeFormat("es-MX", { weekday: "short", day: "numeric" });

export type Agrupar = "severidad" | "empresa";

interface Serie {
  key: string;
  label: string;
  color: string;
  marca: ReactNode;
}

/** Más de este número de empresas: el resto se agrupa en "Otras" (nunca se generan colores nuevos). */
const MAX_SERIES_EMPRESA = 6;

export function AlertasTiempo({
  alerts,
  periodo,
  now,
  agrupar = "severidad",
  empresas = [],
  empresaDe,
}: {
  alerts: AlertEvent[];
  periodo: Periodo;
  now: number;
  agrupar?: Agrupar;
  empresas?: EmpresaVista[];
  empresaDe?: (bus: string) => EmpresaVista | undefined;
}) {
  const porEmpresa = agrupar === "empresa" && !!empresaDe && empresas.length > 0;
  const principales = empresas.slice(0, MAX_SERIES_EMPRESA);
  const series: Serie[] = porEmpresa
    ? [
        ...principales.map((e) => ({ key: e.id, label: e.nombre, color: e.color, marca: <EmpresaTag empresa={e} size="sm" /> })),
        ...(empresas.length > MAX_SERIES_EMPRESA ? [{ key: "_otras", label: "Otras", color: "#9aa1ab", marca: null }] : []),
      ]
    : SEVERIDADES.map((s) => ({ key: s, label: SEVERIDAD_LABEL[s], color: SEV_COLOR[s], marca: <SeverityIcon severidad={s} /> }));
  const serieDe = (a: AlertEvent) => {
    if (!porEmpresa) return a.severidad;
    const id = empresaDe!(a.bus_id)?.id;
    return principales.some((e) => e.id === id) ? id! : "_otras";
  };
  const porDia = periodo === "7d";
  const paso = porDia ? 86_400_000 : 3_600_000;
  const n = porDia ? 7 : 24;
  // Cubetas alineadas a la hora / al día local; la última es la actual.
  const fin = new Date(now);
  if (porDia) fin.setHours(0, 0, 0, 0);
  else fin.setMinutes(0, 0, 0);
  const inicio = fin.getTime() - (n - 1) * paso;
  const filas: Record<string, number>[] = Array.from({ length: n }, (_, i) => ({
    t: inicio + i * paso,
    ...Object.fromEntries(series.map((s) => [s.key, 0])),
  }));
  let total = 0;
  for (const a of alerts) {
    const i = Math.floor((Date.parse(a.creada_en) - inicio) / paso);
    if (i < 0 || i >= n) continue;
    filas[i][serieDe(a)] = (filas[i][serieDe(a)] ?? 0) + 1;
    total++;
  }
  const fmt = (t: number) => (porDia ? diaFmt.format(t) : horaFmt.format(t));

  return (
    <div>
      <ul className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        {series.map((s) => (
          <li key={s.key} className="flex items-center gap-1.5">
            <span aria-hidden className="size-2.5 rounded-sm" style={{ background: s.color }} />
            {s.marca}
            {s.label}
          </li>
        ))}
      </ul>
      {total === 0 ? (
        <Vacio texto="Sin alertas en el periodo." />
      ) : (
        <div className="h-56" role="img" aria-label={`${total} alertas ${porDia ? "en 7 días" : "en 24 horas"}`}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={filas} margin={{ top: 8, right: 4, bottom: 0, left: -20 }} barCategoryGap="20%">
              <CartesianGrid stroke={C.line} vertical={false} />
              <XAxis dataKey="t" tickFormatter={fmt} tick={AXIS} axisLine={false} tickLine={false} minTickGap={24} />
              <YAxis allowDecimals={false} tick={AXIS} axisLine={false} tickLine={false} width={40} />
              <Tooltip
                cursor={{ fill: "rgb(16 24 40 / 0.04)" }}
                labelFormatter={(t: number) => (porDia ? diaFmt.format(t) : `${horaFmt.format(t)} – ${horaFmt.format(t + paso)}`)}
                formatter={(v, name) => [v, series.find((s) => s.key === name)?.label ?? name]}
                contentStyle={TOOLTIP}
              />
              {[...series].reverse().map((s) => (
                <Bar key={s.key} dataKey={s.key} stackId="a" fill={s.color} stroke={C.surface} strokeWidth={1} isAnimationActive={false} maxBarSize={28} />
              ))}
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

const Vacio = ({ texto }: { texto: string }) => (
  <p className="flex items-center gap-2 py-6 text-sm text-muted">
    <IconShield className="text-ok" /> {texto}
  </p>
);

// ---------------------------------------------------------------- Barras horizontales (HTML)

function BarrasHorizontales({
  filas,
  onSelect,
  seleccion,
  etiquetaAccion,
}: {
  filas: { id: string; label: string; n: number; nota?: string; prefijo?: ReactNode }[];
  onSelect: (id: string) => void;
  seleccion?: string;
  etiquetaAccion: (label: string) => string;
}) {
  const max = Math.max(1, ...filas.map((f) => f.n));
  return (
    <ul className="space-y-1">
      {filas.map((f) => (
        <li key={f.id}>
          <button
            onClick={() => onSelect(f.id)}
            aria-label={`${etiquetaAccion(f.label)}: ${f.n}`}
            aria-pressed={seleccion === f.id}
            className={`group grid w-full grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-3 rounded-md px-2 py-1.5 text-left text-sm transition-colors duration-150 hover:bg-canvas ${
              seleccion === f.id ? "bg-accent-soft" : ""
            }`}
          >
            <span className="flex min-w-0 items-center gap-1.5 text-ink" title={f.label}>
              {f.prefijo}
              <span className="truncate">{f.label}</span>
            </span>
            <span className="h-3 rounded-r bg-canvas">
              <span className="block h-3 rounded-r bg-accent" style={{ width: `${(f.n / max) * 100}%` }} />
            </span>
            <span className="tabular min-w-8 text-right font-medium text-ink">
              {f.n}
              {f.nota && <span className="ml-1 text-xs font-normal text-bad">{f.nota}</span>}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function AlertasPorTipo({
  alerts,
  periodo,
  now,
  seleccion,
  onSelect,
}: {
  alerts: AlertEvent[];
  periodo: Periodo;
  now: number;
  seleccion?: string;
  onSelect: (tipo: string) => void;
}) {
  const conteo = new Map<string, number>();
  for (const a of enPeriodo(alerts, periodoMs(periodo), now)) conteo.set(a.tipo, (conteo.get(a.tipo) ?? 0) + 1);
  const filas = [...conteo.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([id, n]) => ({ id, label: tipoLabel(id), n }));
  if (filas.length === 0) return <Vacio texto="Sin alertas en el periodo." />;
  return (
    <BarrasHorizontales filas={filas} onSelect={onSelect} seleccion={seleccion} etiquetaAccion={(l) => `Filtrar bitácora por ${l}`} />
  );
}

export function RankingUnidades({
  alerts,
  periodo,
  now,
  onOpen,
  empresaDe,
}: {
  alerts: AlertEvent[];
  periodo: Periodo;
  now: number;
  onOpen: (bus: string) => void;
  empresaDe?: (bus: string) => EmpresaVista | undefined;
}) {
  const conteo = new Map<string, { n: number; criticas: number }>();
  for (const a of enPeriodo(alerts, periodoMs(periodo), now)) {
    const c = conteo.get(a.bus_id) ?? { n: 0, criticas: 0 };
    c.n++;
    if (a.severidad === "critica") c.criticas++;
    conteo.set(a.bus_id, c);
  }
  const filas = [...conteo.entries()]
    .sort((a, b) => b[1].criticas - a[1].criticas || b[1].n - a[1].n)
    .slice(0, 8)
    .map(([id, c]) => {
      const e = empresaDe?.(id);
      return { id, label: id, n: c.n, nota: c.criticas ? `${c.criticas} crít.` : undefined, prefijo: e && <EmpresaTag empresa={e} size="sm" /> };
    });
  if (filas.length === 0) return <Vacio texto="Ninguna unidad con alertas en el periodo." />;
  return <BarrasHorizontales filas={filas} onSelect={onOpen} etiquetaAccion={(l) => `Abrir ${l}`} />;
}

// ---------------------------------------------------------------- Matriz de sensores

export function MatrizSensores({
  units,
  porBus,
  onOpen,
  empresaDe,
}: {
  units: UnidadResumen[];
  porBus: Map<string, TelemetryEvent[]>;
  onOpen: (bus: string) => void;
  empresaDe?: (bus: string) => EmpresaVista | undefined;
}) {
  const ultimas = new Map(units.map((u) => [u.id, porBus.get(u.id)?.at(-1)?.sensores]));
  const columnas = SENSORS.filter((m) => [...ultimas.values()].some((s) => tieneSensor(s, m.key)));
  if (columnas.length === 0) return <p className="py-6 text-sm text-muted">Esperando lecturas de las unidades…</p>;

  return (
    <div className="-mx-1 max-h-[28rem] overflow-auto overscroll-contain px-1" tabIndex={0} role="region" aria-label="Estado de sensores por unidad">
      <table className="w-full min-w-[640px] text-left text-sm">
        <thead>
          <tr>
            <th className="sticky left-0 top-0 z-20 bg-surface pb-2 pr-3 text-xs font-medium text-muted">Unidad</th>
            {columnas.map((m) => (
              <th key={m.key} className="sticky top-0 z-10 bg-surface px-1 pb-2 text-center text-xs font-medium text-muted" title={m.rango}>
                {m.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {units.map((u) => {
            const h = porBus.get(u.id) ?? [];
            const s = h.at(-1)?.sensores;
            const puerta = puertaAbiertaSegundos(h);
            return (
              <tr key={u.id} className="border-t border-line">
                <th scope="row" className="sticky left-0 z-10 bg-surface py-1.5 pr-3 font-normal">
                  <span className="flex items-center gap-1.5">
                    {(() => {
                      const e = empresaDe?.(u.id);
                      return e && <EmpresaTag empresa={e} size="sm" />;
                    })()}
                    <button onClick={() => onOpen(u.id)} className="tabular whitespace-nowrap rounded px-1 text-accent hover:underline">
                      {u.id}
                    </button>
                  </span>
                  {u.stale && <span className="ml-1 text-xs text-warn">sin datos recientes</span>}
                </th>
                {columnas.map((m) => {
                  const e = s ? estadoSensor(m.key, s, puerta) : undefined;
                  const txt = s && e ? formatValor(m.key, s) : "—";
                  return (
                    <td key={m.key} className="px-1 py-1.5 text-center">
                      <button
                        onClick={() => onOpen(u.id)}
                        title={`${u.id} · ${m.label}: ${txt}${m.unit ? ` ${m.unit}` : ""}`}
                        className={`tabular inline-flex min-h-7 min-w-14 items-center justify-center rounded px-1.5 text-xs font-medium ${
                          e === "atencion" ? "bg-warn-soft text-warn" : e === "normal" ? "bg-ok-soft text-ok" : "text-subtle"
                        }`}
                      >
                        {e === "atencion" && <span aria-hidden className="mr-1">▲</span>}
                        {txt}
                        <span className="sr-only">{e === "atencion" ? " (atención)" : e === "normal" ? " (normal)" : " (no instalado)"}</span>
                      </button>
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------- Comparativa por empresa

export function ComparativaEmpresas({
  empresas,
  units,
  alerts,
  now,
  onOpen,
}: {
  empresas: EmpresaVista[];
  units: UnidadResumen[];
  alerts: AlertEvent[];
  now: number;
  onOpen: (empresaId: string) => void;
}) {
  const DIA = 86_400_000;
  const filas = empresas.map((e) => {
    const us = units.filter((u) => e.buses.includes(u.id));
    const al = alerts.filter((a) => e.buses.includes(a.bus_id));
    const hoy = al.filter((a) => Date.parse(a.creada_en) >= now - DIA);
    return {
      e,
      unidades: us.length,
      reportando: us.filter((u) => u.status !== "sin_datos" && !u.stale).length,
      atencion: us.filter((u) => u.status === "atencion").length,
      hoy: hoy.length,
      criticas: hoy.filter((a) => a.severidad === "critica").length,
      semana: al.filter((a) => Date.parse(a.creada_en) >= now - 7 * DIA).length,
      // Alertas por unidad en 7 días: compara empresas de distinto tamaño.
      porUnidad: us.length ? al.filter((a) => Date.parse(a.creada_en) >= now - 7 * DIA).length / us.length : 0,
    };
  });
  const max = Math.max(1, ...filas.map((f) => f.porUnidad));
  const th = "sticky top-0 bg-surface pb-2 pr-4 text-xs font-medium text-muted";
  return (
    <div className="-mx-1 overflow-x-auto px-1">
      <table className="w-full min-w-[640px] text-left text-sm">
        <thead>
          <tr>
            <th className={th}>Empresa</th>
            <th className={`${th} text-right`}>Reportando</th>
            <th className={`${th} text-right`}>En atención</th>
            <th className={`${th} text-right`}>Alertas 24 h</th>
            <th className={`${th} text-right`}>Críticas 24 h</th>
            <th className={th}>Alertas por unidad (7 días)</th>
          </tr>
        </thead>
        <tbody>
          {filas.map((f) => (
            <tr key={f.e.id} className="border-t border-line">
              <td className="py-2 pr-4">
                <button onClick={() => onOpen(f.e.id)} className="flex items-center gap-2 rounded text-left hover:underline">
                  <EmpresaTag empresa={f.e} size="sm" />
                  <span className="font-medium text-ink">{f.e.nombre}</span>
                </button>
              </td>
              <td className="tabular py-2 pr-4 text-right text-muted">{f.reportando}/{f.unidades}</td>
              <td className={`tabular py-2 pr-4 text-right ${f.atencion ? "font-medium text-warn" : "text-muted"}`}>{f.atencion}</td>
              <td className="tabular py-2 pr-4 text-right text-ink">{f.hoy}</td>
              <td className={`tabular py-2 pr-4 text-right ${f.criticas ? "font-medium text-bad" : "text-muted"}`}>{f.criticas}</td>
              <td className="py-2">
                <span className="flex items-center gap-2">
                  <span className="h-2.5 flex-1 rounded-r bg-canvas">
                    <span className="block h-2.5 rounded-r" style={{ width: `${(f.porUnidad / max) * 100}%`, background: f.e.color }} />
                  </span>
                  <span className="tabular w-10 text-right text-ink">{f.porUnidad.toFixed(1)}</span>
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
