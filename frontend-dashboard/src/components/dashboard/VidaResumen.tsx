// Vida útil — resumen para el técnico (Posventa): en lugar de sensor por sensor, el estado por TIPO de sensor
// y cuántos cambios vienen, para planear refacciones y servicios. El detalle unidad por unidad sigue disponible
// en el panel "Vida útil de sensores".
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { csv } from "../../lib/alertFilters";
import type { VidaUtil } from "../../types/telemetry";

// Literales (espejo de index.css): los atributos SVG de Recharts no siempre resuelven var().
const C = { line: "#dce4f0", subtle: "#56637b", accent: "#1d4ed8" };
const AXIS = { fontSize: 12, fill: C.subtle };
const TOOLTIP = { border: `1px solid ${C.line}`, borderRadius: 6, fontSize: 12, boxShadow: "0 2px 8px rgb(0 0 0 / 0.06)" };

const DIA = 86_400_000;
const MESES = 6;
const mesFmt = new Intl.DateTimeFormat("es-MX", { month: "short", year: "2-digit", timeZone: "UTC" });
const fechaFmt = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", timeZone: "UTC" });
const fecha = (iso: string) => new Date(`${iso}T00:00:00Z`);

/** Días hasta el 100 %: 0 si ya se agotó; undefined si aún no hay ritmo de uso. */
const diasRestantes = (v: VidaUtil) => (v.estado === "rojo" && v.pct >= 100 ? 0 : (v.dias_restantes ?? undefined));
const venceEn = (v: VidaUtil, dias: number) => {
  const d = diasRestantes(v);
  return d !== undefined && d <= dias;
};

export interface TipoSensor {
  clave: string;
  nombre: string;
  modelo: string;
  instalados: number;
  promedio: number;
  verde: number;
  ambar: number;
  rojo: number;
  en30: number;
  en90: number;
  proximo?: VidaUtil;
}

export function porTipo(datos: VidaUtil[]): TipoSensor[] {
  const grupos = new Map<string, VidaUtil[]>();
  for (const v of datos) grupos.set(v.sensor, [...(grupos.get(v.sensor) ?? []), v]);
  return [...grupos.entries()]
    .map(([clave, vs]) => ({
      clave,
      nombre: vs[0].nombre,
      modelo: vs[0].modelo,
      instalados: vs.length,
      promedio: vs.reduce((s, v) => s + v.pct, 0) / vs.length,
      verde: vs.filter((v) => v.estado === "verde").length,
      ambar: vs.filter((v) => v.estado === "ambar").length,
      rojo: vs.filter((v) => v.estado === "rojo").length,
      en30: vs.filter((v) => venceEn(v, 30)).length,
      en90: vs.filter((v) => venceEn(v, 90)).length,
      proximo: [...vs].filter((v) => diasRestantes(v) !== undefined).sort((a, b) => diasRestantes(a)! - diasRestantes(b)!)[0],
    }))
    .sort((a, b) => b.rojo - a.rojo || b.ambar - a.ambar || b.promedio - a.promedio);
}

/** Cambios previstos por mes (los ya agotados cuentan en el mes actual). */
export function cambiosPorMes(datos: VidaUtil[], now: number) {
  const inicio = new Date(now);
  const base = Date.UTC(inicio.getUTCFullYear(), inicio.getUTCMonth(), 1);
  const meses = Array.from({ length: MESES }, (_, i) => {
    const d = new Date(base);
    d.setUTCMonth(d.getUTCMonth() + i);
    return { t: d.getTime(), mes: mesFmt.format(d), total: 0, detalle: new Map<string, number>() };
  });
  for (const v of datos) {
    const d = diasRestantes(v);
    if (d === undefined) continue;
    const cuando = new Date(now + d * DIA);
    const i = (cuando.getUTCFullYear() - inicio.getUTCFullYear()) * 12 + cuando.getUTCMonth() - inicio.getUTCMonth();
    const m = meses[Math.max(0, i)];
    if (!m || i >= MESES) continue;
    m.total++;
    const k = `${v.nombre} (${v.modelo})`;
    m.detalle.set(k, (m.detalle.get(k) ?? 0) + 1);
  }
  return meses;
}

/** Plan de reemplazos (CSV): por tipo de sensor, estado actual y cambios previstos por mes. */
export function planReemplazosCsv(datos: VidaUtil[], now: number): string {
  const tipos = porTipo(datos);
  const meses = cambiosPorMes(datos, now);
  return csv([
    ["sensor", "modelo", "instalados", "desgaste promedio %", "normal", "aviso (80 %)", "cambiar (90 %)", "cambios en 30 d", "cambios en 90 d",
      ...meses.map((m) => `cambios ${m.mes}`)],
    ...tipos.map((t) => [
      t.nombre, t.modelo, t.instalados, t.promedio.toFixed(1), t.verde, t.ambar, t.rojo, t.en30, t.en90,
      ...meses.map((m) => m.detalle.get(`${t.nombre} (${t.modelo})`) ?? 0),
    ]),
  ]);
}

// ---------------------------------------------------------------- Vista

function Tile({ label, valor, nota, tono }: { label: string; valor: number; nota: string; tono?: "bad" | "warn" }) {
  return (
    <div className="rounded-lg bg-canvas px-4 py-3">
      <p className="text-xs font-medium text-muted">{label}</p>
      <p className={`tabular mt-1 text-3xl font-semibold tracking-tight ${tono === "bad" ? "text-bad" : tono === "warn" ? "text-warn" : "text-ink"}`}>
        {valor}
      </p>
      <p className="mt-0.5 text-xs text-muted">{nota}</p>
    </div>
  );
}

/** Reparto de los sensores de un tipo por estado (color + número; nunca solo color). */
function Reparto({ t }: { t: TipoSensor }) {
  const partes = [
    { n: t.rojo, cls: "bg-bad", label: "cambiar" },
    { n: t.ambar, cls: "bg-warn", label: "aviso" },
    { n: t.verde, cls: "bg-ok", label: "normal" },
  ];
  return (
    <div className="min-w-40">
      <div className="flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-chrome" aria-hidden>
        {partes.map((p) => p.n > 0 && <span key={p.label} className={p.cls} style={{ width: `${(p.n / t.instalados) * 100}%` }} />)}
      </div>
      <p className="tabular mt-1 text-xs text-muted">
        {partes.filter((p) => p.n > 0).map((p) => `${p.n} ${p.label}`).join(" · ")}
      </p>
    </div>
  );
}

export function VidaResumen({
  datos,
  cargando,
  error,
  now,
  onDetalle,
}: {
  datos: VidaUtil[];
  cargando: boolean;
  error?: string;
  now: number;
  /** Muestra el detalle sensor por sensor. */
  onDetalle: () => void;
}) {
  if (error) return <p className="py-6 text-sm text-bad">No se pudo cargar la vida útil: {error}</p>;
  if (cargando && datos.length === 0) return <p className="py-6 text-sm text-muted">Cargando…</p>;
  if (datos.length === 0) return <p className="py-6 text-sm text-muted">Sin sensores con vida útil registrada.</p>;

  const tipos = porTipo(datos);
  const meses = cambiosPorMes(datos, now);
  const rojo = datos.filter((v) => v.estado === "rojo").length;
  const ambar = datos.filter((v) => v.estado === "ambar").length;
  const en90 = datos.filter((v) => venceEn(v, 90)).length;
  const datosMes = meses.map((m) => ({ mes: m.mes, total: m.total, detalle: [...m.detalle.entries()] }));

  return (
    <div className="space-y-8">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Sensores monitoreados" valor={datos.length} nota={`${tipos.length} tipos de sensor`} />
        <Tile label="Cambio prioritario" valor={rojo} nota="90 % o más de su vida útil" tono={rojo ? "bad" : undefined} />
        <Tile label="Programar cambio" valor={ambar} nota="entre 80 % y 90 %" tono={ambar ? "warn" : undefined} />
        <Tile label="Cambios en 90 días" valor={en90} nota="refacciones a tener en stock" />
      </div>

      <div>
        <h3 className="mb-2 text-sm font-semibold text-ink">Por tipo de sensor</h3>
        <div className="-mx-1 overflow-x-auto px-1">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead>
              <tr className="text-xs text-muted">
                <th className="pb-2 pr-4 font-medium">Sensor</th>
                <th className="pb-2 pr-4 text-right font-medium">Instalados</th>
                <th className="pb-2 pr-4 text-right font-medium">Desgaste promedio</th>
                <th className="pb-2 pr-4 font-medium">Estado</th>
                <th className="pb-2 pr-4 text-right font-medium">Cambios 30 d</th>
                <th className="pb-2 pr-4 text-right font-medium">Cambios 90 d</th>
                <th className="pb-2 font-medium">Próximo cambio</th>
              </tr>
            </thead>
            <tbody>
              {tipos.map((t) => (
                <tr key={t.clave} className="border-t border-line align-top">
                  <td className="py-2.5 pr-4">
                    <p className="font-medium text-ink">{t.nombre}</p>
                    <p className="text-xs text-muted">{t.modelo}</p>
                  </td>
                  <td className="tabular py-2.5 pr-4 text-right text-ink">{t.instalados}</td>
                  <td className="tabular py-2.5 pr-4 text-right text-ink">{t.promedio.toFixed(0)} %</td>
                  <td className="py-2.5 pr-4"><Reparto t={t} /></td>
                  <td className={`tabular py-2.5 pr-4 text-right ${t.en30 ? "font-medium text-bad" : "text-muted"}`}>{t.en30}</td>
                  <td className={`tabular py-2.5 pr-4 text-right ${t.en90 ? "font-medium text-warn" : "text-muted"}`}>{t.en90}</td>
                  <td className="py-2.5 text-xs text-muted">
                    {t.proximo?.fecha_estimada ? (
                      <>
                        <span className="tabular font-medium text-ink">{fechaFmt.format(fecha(t.proximo.fecha_estimada))}</span>
                        <span className="tabular"> · {t.proximo.bus_id}</span>
                      </>
                    ) : (
                      "sin ritmo de uso"
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h3 className="text-sm font-semibold text-ink">Cambios previstos por mes</h3>
        <p className="mb-3 text-xs text-muted">Sensores que llegan al 100 % de su vida útil en cada mes (los ya agotados cuentan en el mes actual)</p>
        <div className="h-52" role="img" aria-label={datosMes.map((m) => `${m.mes}: ${m.total} cambios`).join("; ")}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={datosMes} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barCategoryGap="30%">
              <CartesianGrid stroke={C.line} vertical={false} />
              <XAxis dataKey="mes" tick={AXIS} axisLine={false} tickLine={false} />
              <YAxis allowDecimals={false} tick={AXIS} axisLine={false} tickLine={false} width={32} />
              <Tooltip
                cursor={{ fill: "rgb(16 24 40 / 0.04)" }}
                content={({ active, payload }) => {
                  const m = active && payload?.[0]?.payload as (typeof datosMes)[number] | undefined;
                  if (!m) return null;
                  return (
                    <div style={TOOLTIP} className="bg-surface px-3 py-2">
                      <p className="font-medium text-ink">{m.mes} · {m.total} {m.total === 1 ? "cambio" : "cambios"}</p>
                      {m.detalle.map(([k, n]) => <p key={k} className="text-muted">{n} × {k}</p>)}
                    </div>
                  );
                }}
              />
              <Bar dataKey="total" fill={C.accent} radius={[4, 4, 0, 0]} maxBarSize={48} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      <button onClick={onDetalle} className="text-sm font-medium text-accent hover:underline">
        Ver sensores uno por uno →
      </button>
    </div>
  );
}
