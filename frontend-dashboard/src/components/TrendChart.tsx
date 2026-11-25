import { useState } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { formatHora, formatHoraCorta } from "../lib/format";
import { SENSORS, tieneSensor, type SensorKey } from "../lib/sensors";
import type { TelemetryEvent } from "../types/telemetry";

// Valores literales (espejo de index.css): los atributos SVG de Recharts no siempre resuelven var().
const C = { line: "#dce4f0", subtle: "#56637b", accent: "#1d4ed8", warn: "#8a5700" }; // = tokens de index.css
const AXIS = { fontSize: 12, fill: C.subtle };

export function TrendChart({ history }: { history: TelemetryEvent[] }) {
  // Solo se ofrecen las variables que la unidad ha reportado en la ventana.
  const disponibles = SENSORS.filter((m) => history.some((t) => tieneSensor(t.sensores, m.key)));
  const [elegido, setKey] = useState<SensorKey>("ac_temp_c");
  const meta = disponibles.find((m) => m.key === elegido) ?? disponibles[0];
  if (!meta) {
    return <p className="grid h-64 place-items-center text-sm text-muted">Esperando datos de esta unidad…</p>;
  }
  const key = meta.key;
  const esBool = meta.tipo === "booleano";
  const textoBool = (v: number) => (meta.tipo === "booleano" ? (v ? meta.textos.si : meta.textos.no) : String(v));

  const data = history
    .filter((t) => tieneSensor(t.sensores, key))
    .map((t) => ({
      t: Date.parse(t.timestamp),
      v: esBool ? (t.sensores[key] ? 1 : 0) : Number(t.sensores[key]),
    }));

  // Alternativa textual de la gráfica (y lectura rápida para todos): actual, mínimo y máximo.
  const valores = data.map((d) => d.v);
  const fmt = (v: number) =>
    meta.tipo === "booleano" ? textoBool(v) : `${v.toFixed(meta.decimales)}${meta.unit ? ` ${meta.unit}` : ""}`;
  const resumen =
    valores.length > 0
      ? meta.tipo === "booleano"
        ? [{ k: "Actual", v: fmt(valores.at(-1)!) }, { k: `Veces "${meta.textos.si}"`, v: String(contarAperturas(valores)) }]
        : [
            { k: "Actual", v: fmt(valores.at(-1)!) },
            { k: "Mínimo", v: fmt(Math.min(...valores)) },
            { k: "Máximo", v: fmt(Math.max(...valores)) },
          ]
      : [];

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Variable a graficar" className="inline-flex flex-wrap gap-1 rounded-md bg-canvas p-1">
          {disponibles.map((s) => (
            <button
              key={s.key}
              aria-pressed={s.key === key}
              onClick={() => setKey(s.key)}
              className={`min-h-8 rounded px-3 text-sm font-medium transition-colors duration-200 ${
                s.key === key ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>

        {resumen.length > 0 && (
          <dl className="flex gap-5 text-sm">
            {resumen.map((r) => (
              <div key={r.k}>
                <dt className="text-xs text-muted">{r.k}</dt>
                <dd className="tabular font-medium">{r.v}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>

      {data.length < 2 ? (
        <p className="grid h-64 place-items-center text-sm text-muted">Esperando datos de esta unidad…</p>
      ) : (
        <div className="h-64" aria-hidden>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -12 }}>
              <CartesianGrid stroke={C.line} vertical={false} />
              <XAxis
                dataKey="t"
                type="number"
                domain={["dataMin", "dataMax"]}
                tickFormatter={formatHoraCorta}
                tick={AXIS}
                axisLine={false}
                tickLine={false}
                minTickGap={48}
              />
              <YAxis
                tick={AXIS}
                axisLine={false}
                tickLine={false}
                domain={esBool ? [0, 1] : ["auto", "auto"]}
                ticks={esBool ? [0, 1] : undefined}
                tickFormatter={esBool ? textoBool : undefined}
                width={esBool ? 84 : 48}
              />
              {meta.limites.map((l) => (
                <ReferenceLine key={l} y={l} stroke={C.warn} strokeDasharray="4 4" strokeOpacity={0.7} />
              ))}
              <Tooltip
                labelFormatter={(t: number) => formatHora(new Date(t).toISOString())}
                formatter={(v) => [fmt(Number(v)), meta.label]}
                contentStyle={{
                  border: `1px solid ${C.line}`,
                  borderRadius: 6,
                  fontSize: 12,
                  boxShadow: "0 2px 8px rgb(0 0 0 / 0.06)",
                }}
              />
              <Line
                type={esBool ? "stepAfter" : "monotone"}
                dataKey="v"
                stroke={C.accent}
                strokeWidth={2}
                dot={false}
                isAnimationActive={false}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

function contarAperturas(v: number[]): number {
  let n = 0;
  for (let i = 1; i < v.length; i++) if (v[i] === 1 && v[i - 1] === 0) n++;
  return n;
}
