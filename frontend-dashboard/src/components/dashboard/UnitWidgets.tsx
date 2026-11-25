import { Area, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { HORAS, HORAS_LABEL, type Horas, type Resumen } from "../../hooks/useResumen";
import { formatDuracion } from "../../lib/format";
import { SENSORS, sensorMeta, type SensorKey, type SensorMeta } from "../../lib/sensors";
import { PeriodoToggle } from "./FleetWidgets";

const C = { line: "#dce4f0", subtle: "#56637b", accent: "#1d4ed8", warn: "#8a5700" }; // = tokens de index.css
const AXIS = { fontSize: 12, fill: C.subtle };
const TOOLTIP = { border: `1px solid ${C.line}`, borderRadius: 6, fontSize: 12, boxShadow: "0 2px 8px rgb(0 0 0 / 0.06)" };

const fecha = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const hora = new Intl.DateTimeFormat("es-MX", { hour: "2-digit", minute: "2-digit" });
const dia = new Intl.DateTimeFormat("es-MX", { weekday: "short", day: "numeric", hour: "2-digit" });

export const HORAS_OPCIONES = HORAS.map((h) => ({ id: String(h) as `${Horas}`, label: HORAS_LABEL[h] }));

/** Sensores con datos en el resumen, en el orden del catálogo. */
export const sensoresEn = (r: Resumen | null) => SENSORS.filter((m) => r?.puntos.some((p) => p.sensores[m.key]));

/** Todas las cubetas del periodo (las que no tienen datos quedan en null → huecos visibles). */
function linea(r: Resumen) {
  const paso = r.bucket_s * 1000;
  const porT = new Map(r.puntos.map((p) => [Math.floor(Date.parse(p.t) / paso) * paso, p]));
  const inicio = Math.floor(Date.parse(r.desde) / paso) * paso;
  const fin = Date.parse(r.hasta);
  const out: { t: number; p: Resumen["puntos"][number] | undefined }[] = [];
  for (let t = inicio; t <= fin; t += paso) out.push({ t, p: porT.get(t) });
  return out;
}

const valorFmt = (m: SensorMeta, v: number) =>
  m.tipo === "booleano" ? `${Math.round(v * 100)} % ${m.textos.si.toLowerCase()}` : `${v.toFixed(m.decimales)}${m.unit ? ` ${m.unit}` : ""}`;

export function SelectorSensor({
  value,
  opciones,
  onChange,
}: {
  value: SensorKey;
  opciones: SensorMeta[];
  onChange: (k: SensorKey) => void;
}) {
  return (
    <>
      <label className="sr-only" htmlFor="historico-sensor">Sensor</label>
      <select
        id="historico-sensor"
        value={value}
        onChange={(e) => onChange(e.target.value as SensorKey)}
        className="h-8 rounded-md border border-line bg-surface px-2 text-sm text-ink"
      >
        {opciones.map((m) => (
          <option key={m.key} value={m.key}>{m.label}</option>
        ))}
      </select>
    </>
  );
}

// ---------------------------------------------------------------- Histórico

export function Historico({ resumen, sensor, cargando }: { resumen: Resumen | null; sensor: SensorKey | undefined; cargando: boolean }) {
  if (!resumen || !sensor) {
    return <p className="grid h-64 place-items-center text-sm text-muted">{cargando ? "Cargando histórico…" : "Sin datos en el periodo."}</p>;
  }
  const m = sensorMeta(sensor);
  const esBool = m.tipo === "booleano";
  const horas = (Date.parse(resumen.hasta) - Date.parse(resumen.desde)) / 3_600_000;
  const tick = (t: number) => (horas > 24 ? dia.format(t) : hora.format(t));
  const data = linea(resumen).map(({ t, p }) => {
    const a = p?.sensores[sensor];
    return {
      t,
      avg: a ? (esBool ? a.avg * 100 : a.avg) : null,
      rango: a && a.min !== null && a.max !== null ? [a.min, a.max] : null,
    };
  });
  const conDatos = data.filter((d) => d.avg !== null);
  if (conDatos.length === 0) return <p className="grid h-64 place-items-center text-sm text-muted">Esta unidad no reportó {m.label.toLowerCase()} en el periodo.</p>;

  const prom = conDatos.reduce((s, d) => s + (d.avg ?? 0), 0) / conDatos.length;
  const fmt = (v: number) => (esBool ? `${Math.round(v)} %` : `${v.toFixed(m.decimales)}${m.unit ? ` ${m.unit}` : ""}`);

  return (
    <div>
      <p className="mb-3 text-xs text-muted">
        {esBool
          ? `Porcentaje del tiempo "${m.textos.si.toLowerCase()}" por intervalo de ${formatDuracion(resumen.bucket_s)}.`
          : `Línea: promedio por intervalo de ${formatDuracion(resumen.bucket_s)} · banda: mínimo–máximo · línea punteada: límite.`}{" "}
        Promedio del periodo: <span className="tabular font-medium text-ink">{fmt(prom)}</span>
      </p>
      <div className="h-64" role="img" aria-label={`Histórico de ${m.label}, promedio ${fmt(prom)}`}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -12 }}>
            <CartesianGrid stroke={C.line} vertical={false} />
            <XAxis dataKey="t" type="number" domain={["dataMin", "dataMax"]} tickFormatter={tick} tick={AXIS} axisLine={false} tickLine={false} minTickGap={48} />
            <YAxis
              tick={AXIS}
              axisLine={false}
              tickLine={false}
              width={48}
              domain={esBool ? [0, 100] : ["auto", "auto"]}
              tickFormatter={esBool ? (v: number) => `${v} %` : undefined}
            />
            {!esBool && m.limites.map((l) => <ReferenceLine key={l} y={l} stroke={C.warn} strokeDasharray="4 4" strokeOpacity={0.7} />)}
            <Tooltip
              labelFormatter={(t: number) => fecha.format(t)}
              formatter={(v, name) =>
                name === "rango" && Array.isArray(v)
                  ? [`${fmt(Number(v[0]))} – ${fmt(Number(v[1]))}`, "Mín – máx"]
                  : [fmt(Number(v)), esBool ? m.textos.si : "Promedio"]
              }
              contentStyle={TOOLTIP}
            />
            {!esBool && (
              <Area dataKey="rango" stroke="none" fill={C.accent} fillOpacity={0.14} isAnimationActive={false} connectNulls={false} />
            )}
            <Line
              dataKey="avg"
              type={esBool ? "stepAfter" : "monotone"}
              stroke={C.accent}
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 4, strokeWidth: 2, stroke: "#fff" }}
              isAnimationActive={false}
              connectNulls={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Conectividad

/** Intervalo de publicación del dispositivo (EDGE_INTERVAL_S). */
const INTERVALO_S = 5;

export function Conectividad({ resumen, cargando }: { resumen: Resumen | null; cargando: boolean }) {
  if (!resumen) return <p className="py-6 text-sm text-muted">{cargando ? "Cargando…" : "Sin datos."}</p>;
  const celdas = linea(resumen);
  const conDatos = celdas.filter((c) => c.p).length;
  const lecturas = resumen.puntos.reduce((s, p) => s + p.n, 0);
  const segundos = (Date.parse(resumen.hasta) - Date.parse(resumen.desde)) / 1000;
  const esperadas = Math.round(segundos / INTERVALO_S);
  let hueco = 0;
  let actual = 0;
  for (const c of celdas) {
    actual = c.p ? 0 : actual + 1;
    hueco = Math.max(hueco, actual);
  }
  const pct = celdas.length ? Math.round((conDatos / celdas.length) * 100) : 0;
  const tono = pct >= 95 ? "text-ok" : pct >= 70 ? "text-warn" : "text-bad";

  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-2 gap-3">
        <div className="rounded-lg bg-canvas px-3 py-2.5">
          <dt className="text-xs text-muted">Tiempo con datos</dt>
          <dd className={`tabular text-2xl font-semibold tracking-tight ${tono}`}>{pct} %</dd>
        </div>
        <div className="rounded-lg bg-canvas px-3 py-2.5">
          <dt className="text-xs text-muted">Hueco más largo</dt>
          <dd className="tabular text-2xl font-semibold tracking-tight text-ink">{hueco ? formatDuracion(hueco * resumen.bucket_s) : "—"}</dd>
        </div>
      </dl>
      <p className="tabular text-xs text-muted">
        {lecturas.toLocaleString("es-MX")} lecturas de ~{esperadas.toLocaleString("es-MX")} esperadas (una cada {INTERVALO_S} s)
      </p>
      <div>
        <div className="flex h-6 gap-px overflow-hidden rounded" role="img" aria-label={`${conDatos} de ${celdas.length} intervalos con datos`}>
          {celdas.map((c) => (
            <span
              key={c.t}
              title={`${fecha.format(c.t)} · ${c.p ? `${c.p.n} lecturas` : "sin datos"}`}
              className={`min-w-px flex-1 ${c.p ? "bg-ok" : "bg-bad-soft"}`}
            />
          ))}
        </div>
        <div className="mt-1 flex justify-between text-xs text-subtle">
          <span>{fecha.format(Date.parse(resumen.desde))}</span>
          <span>ahora</span>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Estadísticas

export function Estadisticas({ resumen, cargando }: { resumen: Resumen | null; cargando: boolean }) {
  const sensores = sensoresEn(resumen);
  if (!resumen || sensores.length === 0) return <p className="py-6 text-sm text-muted">{cargando ? "Cargando…" : "Sin datos en el periodo."}</p>;

  const filas = sensores.map((m) => {
    const pts = resumen.puntos.filter((p) => p.sensores[m.key]);
    const n = pts.reduce((s, p) => s + p.n, 0) || 1;
    const prom = pts.reduce((s, p) => s + p.sensores[m.key]!.avg * p.n, 0) / n;
    if (m.tipo === "booleano") {
      return { m, min: "—", prom: valorFmt(m, prom), max: "—", fuera: undefined as number | undefined };
    }
    const mins = pts.map((p) => p.sensores[m.key]!.min).filter((v): v is number => v !== null);
    const maxs = pts.map((p) => p.sensores[m.key]!.max).filter((v): v is number => v !== null);
    // Intervalos con al menos una lectura fuera de rango (por su mínimo o su máximo).
    const fuera = pts.filter((p) => {
      const a = p.sensores[m.key]!;
      return (a.min !== null && m.atencion(a.min)) || (a.max !== null && m.atencion(a.max));
    }).length;
    return {
      m,
      min: mins.length ? valorFmt(m, Math.min(...mins)) : "—",
      prom: valorFmt(m, prom),
      max: maxs.length ? valorFmt(m, Math.max(...maxs)) : "—",
      fuera: Math.round((fuera / pts.length) * 100),
    };
  });

  return (
    <div className="-mx-1 max-h-[24rem] overflow-auto px-1" tabIndex={0} role="region" aria-label="Estadísticas por sensor">
      <table className="w-full min-w-[560px] text-left text-sm">
        <thead>
          <tr className="text-xs text-muted">
            {["Sensor", "Mínimo", "Promedio", "Máximo", "Fuera de rango"].map((h, i) => (
              <th key={h} className={`sticky top-0 bg-surface pb-2 font-medium ${i ? "text-right" : ""} ${i < 4 ? "pr-4" : ""}`}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {filas.map((f) => (
            <tr key={f.m.key} className="border-t border-line">
              <td className="py-2 pr-4">
                <span className="text-ink">{f.m.label}</span>
                <span className="block text-xs text-muted">{f.m.rango}</span>
              </td>
              <td className="tabular py-2 pr-4 text-right text-muted">{f.min}</td>
              <td className="tabular py-2 pr-4 text-right font-medium text-ink">{f.prom}</td>
              <td className="tabular py-2 pr-4 text-right text-muted">{f.max}</td>
              <td className="py-2 text-right">
                {f.fuera === undefined ? (
                  <span className="text-xs text-subtle">—</span>
                ) : (
                  <span className={`tabular inline-flex items-center gap-2 ${f.fuera > 0 ? "text-warn" : "text-ok"}`}>
                    <span className="h-1.5 w-14 rounded-full bg-canvas">
                      <span className={`block h-1.5 rounded-full ${f.fuera > 0 ? "bg-warn" : "bg-ok"}`} style={{ width: `${Math.max(f.fuera, f.fuera > 0 ? 6 : 0)}%` }} />
                    </span>
                    {f.fuera} %
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-xs text-muted">"Fuera de rango" = porcentaje de intervalos con al menos una lectura fuera de los límites.</p>
    </div>
  );
}

export { PeriodoToggle };
