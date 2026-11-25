// Vista Ingeniería (técnico): qué falló, cómo, cada cuánto y por qué, y cuánto se usó cada componente.
import { Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { EmpresaVista } from "../../lib/empresas";
import { formatRelativo } from "../../lib/format";
import type { Ingenieria } from "../../types/telemetry";
import { EmpresaTag } from "../EmpresaSwitcher";

// Literales (espejo de index.css): los atributos SVG de Recharts no siempre resuelven var().
const C = { line: "#e3e6ea", subtle: "#5f6774", accent: "#0b6b7d", warn: "#8a5700" };
const AXIS = { fontSize: 12, fill: C.subtle };
const TOOLTIP = { border: `1px solid ${C.line}`, borderRadius: 6, fontSize: 12, boxShadow: "0 2px 8px rgb(0 0 0 / 0.06)" };

const n0 = new Intl.NumberFormat("es-MX", { maximumFractionDigits: 0 });
const n1 = new Intl.NumberFormat("es-MX", { maximumFractionDigits: 1 });
const hora = new Intl.DateTimeFormat("es-MX", { hour: "2-digit", minute: "2-digit" });
const dia = new Intl.DateTimeFormat("es-MX", { weekday: "short", day: "numeric" });

/** "cada 40 min", "cada 3.5 h", "cada 2 días". */
export function cadaCuanto(horas: number): string {
  if (horas < 1) return `cada ${n0.format(Math.max(1, horas * 60))} min`;
  if (horas < 48) return `cada ${n1.format(horas)} h`;
  return `cada ${n1.format(horas / 24)} días`;
}

function duracion(s: number): string {
  if (s < 60) return s === 0 ? "instantánea" : `${s} s`;
  if (s < 3600) return `${n0.format(s / 60)} min`;
  return `${n1.format(s / 3600)} h`;
}

function Dato({ valor, unidad, label }: { valor: string; unidad?: string; label: string }) {
  return (
    <div className="min-w-0 rounded-lg bg-canvas px-3 py-2">
      <p className="tabular text-xl font-semibold text-ink">
        {valor}
        {unidad && <span className="ml-1 text-sm font-normal text-muted">{unidad}</span>}
      </p>
      <p className="text-xs text-muted">{label}</p>
    </div>
  );
}

export function IngenieriaPanel({
  data,
  cargando,
  error,
  buses,
  empresaDe,
  onOpen,
  now,
}: {
  data: Ingenieria | null;
  cargando: boolean;
  error?: string;
  /** Unidades del alcance (empresa abierta o todas). */
  buses: Set<string>;
  empresaDe: (bus: string) => EmpresaVista | undefined;
  onOpen: (bus: string) => void;
  now: number;
}) {
  if (error) return <p className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">{error}</p>;
  if (!data) return <p className="text-sm text-muted">{cargando ? "Analizando lecturas…" : "Sin datos."}</p>;

  const unidades = data.unidades.filter((u) => buses.has(u.bus_id));
  const fallas = data.fallas.filter((f) => buses.has(f.bus_id));
  const funcion = data.funcion.filter((f) => buses.has(f.bus_id));
  const total = (k: "aperturas" | "agua_l" | "recargas") => unidades.reduce((s, u) => s + u[k], 0);
  const km = unidades.some((u) => u.km !== null) ? unidades.reduce((s, u) => s + (u.km ?? 0), 0) : null;
  const porDia = data.bucket_s >= 86_400;
  const serie = data.serie.map((p) => ({ ...p, ts: Date.parse(p.t) }));
  const vecesFalla = fallas.reduce((s, f) => s + f.veces, 0);
  const unidadTag = (bus: string) => {
    const e = empresaDe(bus);
    return (
      <button type="button" onClick={() => onOpen(bus)} className="flex items-center gap-1.5 font-medium text-accent hover:underline">
        {e && <EmpresaTag empresa={e} size="sm" />}
        <span className="tabular">{bus}</span>
      </button>
    );
  };

  return (
    <div className="flex flex-col gap-6">
      {/* ---- Uso ---- */}
      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-semibold text-ink">Uso de los componentes</h3>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Dato valor={n0.format(total("aperturas"))} label="aperturas de la puerta del WC" />
          <Dato valor={n0.format(total("agua_l"))} unidad="L" label={`agua consumida · tanque de ${n0.format(data.tanque_l)} L`} />
          <Dato valor={n0.format(total("recargas"))} label="recargas del tanque" />
          <Dato valor={km === null ? "—" : n0.format(km)} unidad={km === null ? undefined : "km"} label="recorridos (FMS)" />
        </div>
        {serie.length > 0 && (
          <div className="h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={serie} margin={{ top: 8, right: 8, bottom: 0, left: -8 }}>
                <CartesianGrid stroke={C.line} vertical={false} />
                <XAxis
                  dataKey="ts"
                  type="number"
                  scale="time"
                  domain={["dataMin", "dataMax"]}
                  tickFormatter={(t) => (porDia ? dia : hora).format(t)}
                  tick={AXIS}
                  stroke={C.line}
                />
                <YAxis yAxisId="l" tick={AXIS} stroke={C.line} width={48} unit=" L" />
                <YAxis yAxisId="a" orientation="right" tick={AXIS} stroke={C.line} width={36} allowDecimals={false} />
                <Tooltip
                  contentStyle={TOOLTIP}
                  labelFormatter={(t) => (porDia ? dia : hora).format(Number(t))}
                  formatter={(v, name) => (name === "agua_l" ? [`${n1.format(Number(v))} L`, "Agua"] : [n0.format(Number(v)), "Aperturas"])}
                />
                <Bar yAxisId="l" dataKey="agua_l" fill={C.accent} radius={[3, 3, 0, 0]} maxBarSize={28} />
                <Line yAxisId="a" dataKey="aperturas" stroke={C.warn} strokeWidth={2} dot={false} type="monotone" />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        )}
        <p className="text-xs text-muted">
          Barras: litros de agua por {porDia ? "día" : "hora"} · línea: aperturas de la puerta. El sensor mide % del tanque y se escala a {n0.format(data.tanque_l)} L.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead className="text-left text-xs text-muted">
              <tr className="border-b border-line">
                <th className="py-2 pr-3 font-medium">Unidad</th>
                <th className="py-2 pr-3 text-right font-medium">Aperturas</th>
                <th className="py-2 pr-3 text-right font-medium">Agua</th>
                <th className="py-2 pr-3 text-right font-medium">Recargas</th>
                <th className="py-2 pr-3 text-right font-medium">km</th>
                <th className="py-2 pr-3 text-right font-medium">h motor</th>
                <th className="py-2 text-right font-medium">Fallas de sensor</th>
              </tr>
            </thead>
            <tbody className="tabular divide-y divide-line">
              {unidades.map((u) => (
                <tr key={u.bus_id}>
                  <td className="py-2 pr-3">{unidadTag(u.bus_id)}</td>
                  <td className="py-2 pr-3 text-right">{n0.format(u.aperturas)}</td>
                  <td className="py-2 pr-3 text-right">{n0.format(u.agua_l)} L</td>
                  <td className="py-2 pr-3 text-right">{u.recargas}</td>
                  <td className="py-2 pr-3 text-right">{u.km === null ? "—" : n0.format(u.km)}</td>
                  <td className="py-2 pr-3 text-right">{u.horas_motor === null ? "—" : n1.format(u.horas_motor)}</td>
                  <td className={`py-2 text-right ${u.fallas > 0 ? "font-semibold text-warn" : ""}`}>{u.fallas}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* ---- Fallas de sensor ---- */}
      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold text-ink">Fallas de los sensores</h3>
          <span className="text-xs text-muted">{n0.format(vecesFalla)} en el periodo · el sensor mintió o dejó de responder</span>
        </div>
        {fallas.length === 0 ? (
          <p className="rounded-lg bg-ok-soft px-3 py-2 text-sm text-ok">Ningún sensor falló en este periodo.</p>
        ) : (
          <div className="max-h-[28rem] overflow-auto overscroll-contain">
            <table className="w-full min-w-[820px] text-sm">
              <thead className="sticky top-0 bg-surface text-left text-xs text-muted">
                <tr className="border-b border-line">
                  <th className="py-2 pr-3 font-medium">Unidad</th>
                  <th className="py-2 pr-3 font-medium">Qué falló</th>
                  <th className="py-2 pr-3 font-medium">Cómo</th>
                  <th className="py-2 pr-3 text-right font-medium">Veces</th>
                  <th className="py-2 pr-3 font-medium">Cada cuánto</th>
                  <th className="py-2 pr-3 font-medium">Duración</th>
                  <th className="py-2 pr-3 font-medium">Última</th>
                  <th className="py-2 font-medium">Causa probable</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line align-top">
                {fallas.map((f) => (
                  <tr key={`${f.bus_id}|${f.sensor}|${f.tipo}`}>
                    <td className="py-2 pr-3">{unidadTag(f.bus_id)}</td>
                    <td className="py-2 pr-3 text-ink">
                      {f.nombre}
                      <span className="block text-xs text-muted">{f.modelo}</span>
                    </td>
                    <td className="py-2 pr-3 text-ink">{f.como}</td>
                    <td className="tabular py-2 pr-3 text-right font-semibold text-ink">{f.veces}</td>
                    <td className="tabular py-2 pr-3 whitespace-nowrap text-ink">{cadaCuanto(f.cada_horas)}</td>
                    <td className="tabular py-2 pr-3 whitespace-nowrap text-muted">{duracion(f.duracion_s)}</td>
                    <td className="py-2 pr-3 whitespace-nowrap text-muted">{formatRelativo(f.ultima, now)}</td>
                    <td className="py-2 text-muted">{f.causa}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* ---- Fallas de función ---- */}
      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-semibold text-ink">Fallas del aire acondicionado</h3>
        {funcion.length === 0 ? (
          <p className="text-sm text-muted">El A/C se mantuvo en rango en todas las unidades.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-line text-sm">
            {funcion.map((f) => (
              <li key={`${f.bus_id}|${f.tipo}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2">
                {unidadTag(f.bus_id)}
                <span className="text-ink">{f.como}</span>
                <span className="tabular font-semibold text-ink">{f.veces} veces</span>
                <span className="tabular text-muted">{cadaCuanto(f.cada_horas)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
