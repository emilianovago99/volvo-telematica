// Comparativa por modelo (técnico): qué modelo falla más y en qué componente. Todo normalizado por unidad.
import { Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { COMPONENTES, nombreCorto, promedioFlota, type MetricaModelo } from "../../lib/modelos";

// Literales (espejo de index.css): los atributos SVG de Recharts no siempre resuelven var().
const C = { line: "#dce4f0", subtle: "#56637b", accent: "#1d4ed8", ink: "#0b1b3f" };
const AXIS = { fontSize: 12, fill: C.subtle };
const TOOLTIP = { border: `1px solid ${C.line}`, borderRadius: 6, fontSize: 12, boxShadow: "0 2px 8px rgb(0 0 0 / 0.06)" };

/** Mapa de calor secuencial de un solo tono (acento): más oscuro = más unidades afectadas. */
function celdaColor(p: number): { background: string; color: string } {
  if (p === 0) return { background: "transparent", color: C.subtle };
  const pasos = [0.12, 0.25, 0.45, 0.7, 0.9];
  const a = pasos[Math.min(pasos.length - 1, Math.floor(p * pasos.length))];
  return { background: `rgb(29 78 216 / ${a})`, color: a >= 0.9 ? "#ffffff" : C.ink };
}

export function ComparativaModelos({ metricas, dias }: { metricas: MetricaModelo[]; dias: number }) {
  if (metricas.length === 0) return <p className="py-6 text-sm text-muted">Sin unidades en el alcance.</p>;
  const prom = promedioFlota(metricas);
  const datos = metricas.map((m) => ({ modelo: nombreCorto(m.modelo), valor: Number(m.porUnidadDia.toFixed(2)), unidades: m.unidades.length }));
  const columnas = COMPONENTES.filter((c) => metricas.some((m) => m.afectadas[c.id]?.length));

  return (
    <div className="grid gap-8 lg:grid-cols-5">
      <div className="lg:col-span-2">
        <h3 className="text-sm font-semibold text-ink">Alertas por unidad al día</h3>
        <p className="mb-3 text-xs text-muted">
          Últimos {dias === 1 ? "24 h" : `${dias} días`} · la línea punteada es el promedio de la flota ({prom.toFixed(2)})
        </p>
        <div className="h-56" role="img" aria-label={datos.map((d) => `${d.modelo}: ${d.valor} alertas por unidad al día`).join("; ")}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={datos} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barCategoryGap="30%">
              <CartesianGrid stroke={C.line} vertical={false} />
              <XAxis dataKey="modelo" tick={AXIS} axisLine={false} tickLine={false} />
              <YAxis tick={AXIS} axisLine={false} tickLine={false} width={40} tickFormatter={(v: number) => v.toFixed(2)} />
              <Tooltip
                cursor={{ fill: "rgb(16 24 40 / 0.04)" }}
                formatter={(v, _n, p) => [`${v} (${(p.payload as { unidades: number }).unidades} unidades)`, "Alertas por unidad al día"]}
                contentStyle={TOOLTIP}
              />
              {prom > 0 && <ReferenceLine y={prom} stroke={C.subtle} strokeDasharray="4 4" />}
              <Bar dataKey="valor" fill={C.accent} radius={[4, 4, 0, 0]} maxBarSize={48} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div className="min-w-0 lg:col-span-3">
        <h3 className="text-sm font-semibold text-ink">Unidades afectadas por componente</h3>
        <p className="mb-3 text-xs text-muted">% de las unidades de cada modelo con al menos una alerta del componente</p>
        {columnas.length === 0 ? (
          <p className="py-6 text-sm text-muted">Ningún componente con alertas en el periodo.</p>
        ) : (
          <div className="-mx-1 overflow-x-auto px-1">
            <table className="w-full min-w-[480px] border-separate border-spacing-0.5 text-sm">
              <thead>
                <tr>
                  <th className="pb-1 pr-3 text-left text-xs font-medium text-muted">Modelo</th>
                  {columnas.map((c) => (
                    <th key={c.id} className="px-1 pb-1 text-center text-xs font-medium text-muted">{c.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {metricas.map((m) => (
                  <tr key={m.modelo.id}>
                    <th scope="row" className="whitespace-nowrap py-1 pr-3 text-left font-medium text-ink">
                      {nombreCorto(m.modelo)}
                      <span className="ml-1 text-xs font-normal text-muted">({m.unidades.length})</span>
                    </th>
                    {columnas.map((c) => {
                      const af = m.afectadas[c.id] ?? [];
                      const p = af.length / m.unidades.length;
                      return (
                        <td
                          key={c.id}
                          title={af.length ? `${c.label} · ${nombreCorto(m.modelo)}: ${af.join(", ")}` : undefined}
                          style={celdaColor(p)}
                          className="tabular h-10 rounded text-center text-xs font-medium"
                        >
                          {af.length ? `${Math.round(p * 100)} %` : "—"}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
