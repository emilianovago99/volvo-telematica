// Capa 1 (pestaña "Inicio"): lo que cada rol necesita ver al entrar, en pocos segundos.
//  - Responsable: ¿cuántas unidades tengo, cuántas operan bien y cuáles requieren servicio y por qué?
//  - Técnico: ¿cómo está el producto? Indicadores normalizados, estado por modelo y hallazgos automáticos.
import type { ReactNode } from "react";
import type { PestanaId } from "../../lib/layout";
import type { Modelo } from "../../lib/flota";
import { formatRelativo } from "../../lib/format";
import { componenteDe, componenteLabel, hallazgos, metricasPorModelo, nombreCorto, promedioFlota } from "../../lib/modelos";
import { SENSORS, estadoSensor, formatValor, puertaAbiertaSegundos } from "../../lib/sensors";
import type { AlertEvent, TelemetryEvent, VidaUtil } from "../../types/telemetry";
import type { EmpresaVista } from "../../lib/empresas";
import { EmpresaTag } from "../EmpresaSwitcher";
import { IconShield, IconWarning } from "../icons";

const DIA = 86_400_000;
const HORA = 3_600_000;

export interface UnidadInicio {
  id: string;
  status: "normal" | "atencion" | "sin_datos";
  stale: boolean;
  /** ISO de la última lectura. */
  ultima?: string;
}

// ---------------------------------------------------------------- Piezas comunes

type Tono = "bad" | "warn" | "ok";
const TONO: Record<Tono, string> = { bad: "text-bad", warn: "text-warn", ok: "text-ok" };

interface Tile {
  label: string;
  valor: ReactNode;
  nota?: string;
  tono?: Tono;
  onClick?: () => void;
}

function Tiles({ tiles }: { tiles: Tile[] }) {
  return (
    <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {tiles.map((t) => {
        const contenido = (
          <>
            <dt className="text-xs font-medium text-muted">{t.label}</dt>
            <dd className={`tabular mt-1 text-3xl font-bold tracking-tight ${t.tono ? TONO[t.tono] : "text-ink"}`}>{t.valor}</dd>
            {t.nota && <dd className="mt-0.5 text-xs text-muted">{t.nota}</dd>}
          </>
        );
        return t.onClick ? (
          <button
            key={t.label}
            onClick={t.onClick}
            className="group relative overflow-hidden rounded-xl border border-line/70 bg-linear-to-b from-surface to-canvas px-4 py-3 text-left transition-[transform,box-shadow,border-color] duration-200 hover:-translate-y-0.5 hover:border-accent/30 hover:shadow-[var(--shadow-raised)]"
          >
            {contenido}
          </button>
        ) : (
          <div key={t.label} className="rounded-xl border border-line/70 bg-linear-to-b from-surface to-canvas px-4 py-3">
            {contenido}
          </div>
        );
      })}
    </dl>
  );
}

function Lista({ titulo, vacio, children }: { titulo: string; vacio: string | false; children: ReactNode }) {
  return (
    <div className="mt-6">
      <h3 className="mb-2 text-sm font-semibold text-ink">{titulo}</h3>
      {vacio ? (
        <p className="flex items-center gap-2 rounded-lg bg-ok-soft px-3 py-3 text-sm font-medium text-ok">
          <IconShield width={16} height={16} /> {vacio}
        </p>
      ) : (
        <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line">{children}</ul>
      )}
    </div>
  );
}

function Fila({ tono, onClick, children, extra }: { tono: Tono; onClick: () => void; children: ReactNode; extra?: ReactNode }) {
  return (
    <li>
      <button onClick={onClick} className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm transition-colors duration-150 hover:bg-canvas">
        <IconWarning width={16} height={16} className={`shrink-0 ${TONO[tono]}`} />
        <span className="sr-only">{tono === "bad" ? "Crítico: " : "Atención: "}</span>
        <span className="min-w-0 flex-1">{children}</span>
        {extra && <span className="tabular shrink-0 text-xs text-muted">{extra}</span>}
      </button>
    </li>
  );
}

const sinSenal = (u: UnidadInicio) => u.status === "sin_datos" || u.stale;

const fechaCorta = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", timeZone: "UTC" });
/** "cambio estimado 12 dic" a partir de la fecha en que el sensor llega al 100 %. */
const cambioEstimado = (v: VidaUtil) =>
  v.fecha_estimada ? `cambio estimado ${fechaCorta.format(new Date(`${v.fecha_estimada}T00:00:00Z`))}` : undefined;
/** "Sensor de temperatura del A/C (DS18B20)": solo la primera letra en minúscula (respeta "A/C"). */
const nombreSensor = (v: VidaUtil) => `Sensor de ${v.nombre.charAt(0).toLowerCase()}${v.nombre.slice(1)} (${v.modelo})`;
const textoVida = (v: VidaUtil) => `${nombreSensor(v)} al ${Math.round(v.pct)} % de su vida útil`;

// ---------------------------------------------------------------- Responsable

interface Pendiente {
  bus: string;
  texto: string;
  tono: Tono;
  desde?: string;
}

/** Qué requiere atención en cada unidad ahora mismo (según su última lectura), lo crítico primero. */
function pendientes(units: UnidadInicio[], porBus: Map<string, TelemetryEvent[]>, alerts: AlertEvent[], now: number): Pendiente[] {
  const out: Pendiente[] = [];
  for (const u of units) {
    if (sinSenal(u)) {
      out.push({
        bus: u.id,
        texto: u.ultima ? "Sin señal" : "Aún no ha enviado datos",
        tono: "warn",
        desde: u.ultima,
      });
      continue;
    }
    const h = porBus.get(u.id) ?? [];
    const s = h.at(-1)?.sensores;
    if (!s) continue;
    const puerta = puertaAbiertaSegundos(h);
    for (const m of SENSORS) {
      if (estadoSensor(m.key, s, puerta) !== "atencion") continue;
      // Desde cuándo: la alerta más reciente de ese componente en la unidad (si la hay en 24 h).
      const alerta = alerts.find(
        (a) => a.bus_id === u.id && componenteDe(a.tipo) === m.zona && Date.parse(a.creada_en) >= now - DIA,
      );
      const valor = formatValor(m.key, s);
      out.push({
        bus: u.id,
        texto: m.tipo === "booleano" ? `${m.label}: ${valor.toLowerCase()}` : `${m.label}: ${valor} ${m.unit} (${m.rango})`,
        tono: m.zona === "seguridad" ? "bad" : "warn",
        desde: alerta?.creada_en,
      });
    }
  }
  return out.sort((a, b) => (a.tono === b.tono ? 0 : a.tono === "bad" ? -1 : 1));
}

export function InicioResponsable({
  units,
  porBus,
  alerts,
  now,
  onOpen,
  onTab,
  vida,
}: {
  units: UnidadInicio[];
  porBus: Map<string, TelemetryEvent[]>;
  alerts: AlertEvent[];
  now: number;
  onOpen: (bus: string) => void;
  onTab: (id: PestanaId) => void;
  /** Vida útil de los sensores de estas unidades. */
  vida: VidaUtil[];
}) {
  const ids = new Set(units.map((u) => u.id));
  const vidaPropia = vida.filter((v) => ids.has(v.bus_id)).sort((a, b) => b.pct - a.pct);
  const cambiar = vidaPropia.filter((v) => v.estado === "rojo");
  const proximos = vidaPropia.filter((v) => v.estado === "ambar");
  // Requiere servicio: algún sistema fuera de rango ahora, o un sensor que ya hay que cambiar (≥ 90 %).
  const conServicio = new Set([
    ...units.filter((u) => u.status === "atencion" && !u.stale).map((u) => u.id),
    ...cambiar.map((v) => v.bus_id),
  ]);
  const operando = units.filter((u) => u.status === "normal" && !u.stale && !conServicio.has(u.id)).length;
  const servicio = conServicio.size;
  const senal = units.filter(sinSenal).length;
  const lista = pendientes(units, porBus, alerts, now);
  const criticas = lista.filter((p) => p.tono === "bad").length;

  return (
    <div>
      <Tiles
        tiles={[
          { label: "Unidades", valor: units.length, nota: "en tu flota", onClick: () => onTab("unidades") },
          {
            label: "Operando normal",
            valor: operando,
            nota: units.length ? `${Math.round((operando / units.length) * 100)} % de la flota` : undefined,
            tono: units.length && operando === units.length ? "ok" : undefined,
            onClick: () => onTab("unidades"),
          },
          {
            label: "Requieren servicio",
            valor: servicio,
            nota: criticas
              ? `${criticas} de seguridad`
              : cambiar.length
                ? `${cambiar.length} ${cambiar.length === 1 ? "sensor" : "sensores"} por cambiar`
                : servicio
                  ? "algún sistema fuera de rango"
                  : "ninguna",
            tono: criticas ? "bad" : servicio ? "warn" : undefined,
            onClick: () => onTab("unidades"),
          },
          {
            label: "Sin señal",
            valor: senal,
            nota: senal ? "sin datos recientes" : "todas reportando",
            tono: senal ? "warn" : undefined,
            onClick: () => onTab("unidades"),
          },
        ]}
      />
      <Lista titulo="Requieren atención" vacio={lista.length + cambiar.length === 0 && "Todas las unidades en orden"}>
        {lista.map((p, i) => (
          <Fila key={`${p.bus}-${i}`} tono={p.tono} onClick={() => onOpen(p.bus)} extra={p.desde && formatRelativo(p.desde, now)}>
            <span className="tabular font-medium text-ink">{p.bus}</span>
            <span className="text-muted"> · {p.texto}</span>
          </Fila>
        ))}
        {cambiar.map((v) => (
          <Fila key={`vida-${v.id}`} tono="warn" onClick={() => onTab("mantenimiento")} extra="cambiar ya">
            <span className="tabular font-medium text-ink">{v.bus_id}</span>
            <span className="text-muted"> · {textoVida(v)}</span>
          </Fila>
        ))}
      </Lista>
      {proximos.length > 0 && (
        <div className="mt-6">
          <h3 className="mb-2 text-sm font-semibold text-ink">Mantenimiento próximo</h3>
          <ul className="divide-y divide-line rounded-lg border border-line">
            {proximos.map((v) => (
              <li key={v.id}>
                <button
                  onClick={() => onTab("mantenimiento")}
                  className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm transition-colors duration-150 hover:bg-canvas"
                >
                  <span className="tabular w-12 shrink-0 text-right font-medium text-warn">{Math.round(v.pct)} %</span>
                  <span className="min-w-0 flex-1">
                    <span className="tabular font-medium text-ink">{v.bus_id}</span>
                    <span className="text-muted"> · {nombreSensor(v)}</span>
                  </span>
                  {cambioEstimado(v) && <span className="shrink-0 text-xs text-muted">{cambioEstimado(v)}</span>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Técnico

/** "▲ 12 %" / "▼ 5 %" frente al periodo anterior (subir = peor). */
function Delta({ actual, previo }: { actual: number; previo?: number }) {
  if (previo === undefined || previo === 0) return null;
  const d = (actual - previo) / previo;
  if (Math.abs(d) < 0.01) return <span className="text-xs text-muted">igual</span>;
  return (
    <span className={`text-xs font-medium ${d > 0 ? "text-bad" : "text-ok"}`}>
      {d > 0 ? "▲" : "▼"} {Math.round(Math.abs(d) * 100)} %
      <span className="sr-only">{d > 0 ? " más que el periodo anterior" : " menos que el periodo anterior"}</span>
    </span>
  );
}

export const DIAS_INICIO = 7;

export function InicioTecnico({
  units,
  alerts,
  now,
  modeloDe,
  bloqueados,
  empresa,
  onTab,
  vida,
}: {
  units: UnidadInicio[];
  alerts: AlertEvent[];
  /** Vida útil de los sensores de toda la flota. */
  vida: VidaUtil[];
  now: number;
  modeloDe: (bus: string) => Modelo;
  /** Mensajes rechazados en 24 h. */
  bloqueados?: number;
  /** Empresa filtrada (si la hay). */
  empresa?: EmpresaVista;
  onTab: (id: PestanaId) => void;
}) {
  const dias = DIAS_INICIO;
  const m = metricasPorModelo(units, alerts, modeloDe, now, dias);
  const prom = promedioFlota(m);
  const promPrevio = (() => {
    const con = m.filter((x) => x.previo !== undefined);
    const n = con.reduce((s, x) => s + x.unidades.length, 0);
    return n ? con.reduce((s, x) => s + (x.previo ?? 0) * x.unidades.length, 0) / n : undefined;
  })();
  const reportando = units.filter((u) => !sinSenal(u)).length;
  // Sin señal por más de 1 h: ya no es un corte momentáneo de cobertura.
  const sinSenal1h = units.filter((u) => u.status === "sin_datos" || (u.stale && (!u.ultima || now - Date.parse(u.ultima) > HORA))).length;
  const ids = new Set(units.map((u) => u.id));
  const lista = hallazgos(m, sinSenal1h, bloqueados, dias, vida.filter((v) => ids.has(v.bus_id)));

  return (
    <div>
      <Tiles
        tiles={[
          { label: "Unidades operando", valor: units.length, nota: empresa ? empresa.nombre : `${m.length} modelos` },
          {
            label: "Reportando ahora",
            valor: units.length ? `${Math.round((reportando / units.length) * 100)} %` : "—",
            nota: `${reportando} de ${units.length} unidades`,
            tono: reportando === units.length ? "ok" : "warn",
            onClick: () => onTab("unidades"),
          },
          {
            label: "Alertas por unidad al día",
            valor: (
              <span className="flex items-baseline gap-2">
                {prom.toFixed(2)} <Delta actual={prom} previo={promPrevio} />
              </span>
            ),
            nota: `promedio de ${dias} días`,
            onClick: () => onTab("modelos"),
          },
          {
            label: "Ataques bloqueados 24 h",
            valor: bloqueados ?? "—",
            nota: bloqueados ? "ver Seguridad" : bloqueados === 0 ? "sin incidentes" : "sin datos",
            tono: bloqueados ? "bad" : bloqueados === 0 ? "ok" : undefined,
            onClick: () => onTab("seguridad"),
          },
        ]}
      />

      <div className="mt-6">
        <h3 className="mb-2 text-sm font-semibold text-ink">Por modelo</h3>
        <div className="-mx-1 overflow-x-auto px-1">
          <table className="w-full min-w-[560px] text-left text-sm">
            <thead>
              <tr className="text-xs text-muted">
                <th className="pb-2 pr-4 font-medium">Modelo</th>
                <th className="pb-2 pr-4 text-right font-medium">Unidades</th>
                <th className="pb-2 pr-4 text-right font-medium">Alertas/unidad/día</th>
                <th className="pb-2 font-medium">Componente que más falla</th>
              </tr>
            </thead>
            <tbody>
              {m.map((x) => (
                <tr key={x.modelo.id} className="border-t border-line">
                  <td className="py-2 pr-4">
                    <button onClick={() => onTab("modelos")} className="font-medium text-accent hover:underline">
                      {nombreCorto(x.modelo)}
                    </button>
                  </td>
                  <td className="tabular py-2 pr-4 text-right text-muted">{x.unidades.length}</td>
                  <td className="tabular py-2 pr-4 text-right">
                    <span className="flex items-center justify-end gap-2">
                      <Delta actual={x.porUnidadDia} previo={x.previo} />
                      <span className={`font-medium ${m.length > 1 && prom > 0 && x.porUnidadDia >= prom * 1.5 ? "text-warn" : "text-ink"}`}>
                        {x.porUnidadDia.toFixed(2)}
                      </span>
                    </span>
                  </td>
                  <td className="py-2 text-muted">
                    {x.peor ? `${componenteLabel(x.peor)} (${x.afectadas[x.peor]!.length} de ${x.unidades.length})` : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <Lista titulo="Hallazgos" vacio={lista.length === 0 && "Sin hallazgos: el producto opera dentro de lo normal"}>
        {lista.map((h, i) => (
          <Fila key={i} tono={h.tono} onClick={() => onTab(h.destino)}>
            <span className="text-ink">{h.texto}</span>
          </Fila>
        ))}
      </Lista>
      {empresa && (
        <p className="mt-3 flex items-center gap-1.5 text-xs text-muted">
          Filtrado por <EmpresaTag empresa={empresa} size="sm" /> {empresa.nombre}
        </p>
      )}
    </div>
  );
}
