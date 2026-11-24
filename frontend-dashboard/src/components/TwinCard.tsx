import { useState } from "react";
import { useReducedMotion } from "../hooks/useReducedMotion";
import type { Estado } from "../lib/sensors";
import type { Sensores } from "../types/telemetry";
import { BusTwin3D, type TwinView } from "./BusTwin3D";

const VIEWS: { id: TwinView; label: string }[] = [
  { id: "exterior", label: "Exterior" },
  { id: "interior", label: "Interior" },
];

/** Gemelo digital con controles de vista (exterior/interior) y de giro automático. */
export function TwinCard({
  sensores,
  estados,
}: {
  sensores?: Sensores;
  estados: { ac?: Estado; wc?: Estado; luz?: Estado };
}) {
  const [view, setView] = useState<TwinView>("exterior");
  const [rotate, setRotate] = useState(true);
  const reducedMotion = useReducedMotion();
  const puedeGirar = view === "exterior" && !reducedMotion;

  return (
    <section className="relative overflow-hidden rounded-xl border border-line bg-linear-to-b from-[#eef2f4] to-[#dfe5e9]">
      <header className="pointer-events-none absolute inset-x-0 top-0 z-30 flex flex-wrap items-start justify-between gap-3 p-4">
        <div>
          <h2 className="text-[15px] font-semibold text-ink">Gemelo digital</h2>
          <p className="text-xs text-muted">
            {view === "exterior" ? "Arrastra para girar el modelo" : "Techo y costado retirados para ver el interior"}
          </p>
        </div>
        <div className="pointer-events-auto flex items-center gap-2">
          <div role="group" aria-label="Vista del modelo" className="inline-flex rounded-lg bg-surface/90 p-1 shadow-sm">
            {VIEWS.map((v) => (
              <button
                key={v.id}
                aria-pressed={view === v.id}
                onClick={() => setView(v.id)}
                className={`min-h-8 rounded-md px-3 text-sm font-medium transition-colors duration-200 ${
                  view === v.id ? "bg-accent text-white" : "text-muted hover:text-ink"
                }`}
              >
                {v.label}
              </button>
            ))}
          </div>
          {puedeGirar && (
            <button
              aria-pressed={rotate}
              onClick={() => setRotate((r) => !r)}
              className="min-h-10 rounded-lg bg-surface/90 px-3 text-sm font-medium text-ink shadow-sm transition-colors duration-200 hover:bg-surface"
            >
              {rotate ? "Pausar giro" : "Girar"}
            </button>
          )}
        </div>
      </header>

      <BusTwin3D
        sensores={sensores}
        estados={estados}
        view={view}
        rotate={rotate}
        reducedMotion={reducedMotion}
        className="h-[380px] w-full sm:h-[460px]"
      />

      <ul className="pointer-events-none absolute bottom-3 left-4 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted" aria-hidden>
        <Legend color="bg-ok" label="Normal" />
        <Legend color="bg-[#c2560f]" label="Atención" />
        <Legend color="bg-[#aab1ba]" label="Sin datos" />
      </ul>
    </section>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  return (
    <li className="flex items-center gap-1.5">
      <span className={`size-2 rounded-full ${color}`} />
      {label}
    </li>
  );
}
