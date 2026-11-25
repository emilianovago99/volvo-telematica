import { useEffect, useRef, useState, type ReactNode } from "react";
import { useReducedMotion } from "../hooks/useReducedMotion";
import { describirModelo, type Librea, type Modelo } from "../lib/flota";
import type { Estado } from "../lib/sensors";
import type { Sensores, Vehiculo } from "../types/telemetry";
import { BusTwin3D, type TwinApi, type TwinView } from "./BusTwin3D";
import { IconCollapse, IconExpand, IconMinus, IconPlus, IconReset } from "./icons";
import { Segmented } from "./ui/motion";

const VIEWS: { id: TwinView; label: string }[] = [
  { id: "exterior", label: "Exterior" },
  { id: "interior", label: "Interior" },
  { id: "instalacion", label: "Instalación" },
];

/**
 * Gemelo digital con controles: vista exterior/interior, giro automático, zoom, restablecer
 * y pantalla completa (API Fullscreen; si el navegador no la permite, se expande sobre la página).
 */
export function TwinCard({
  busId,
  sensores,
  vehiculo,
  estados,
  modelo,
  librea,
  lectura,
  stale = false,
  onEstilo,
}: {
  busId?: string;
  sensores?: Sensores;
  /** Datos del FMS Gateway (CAN, solo escucha). */
  vehiculo?: Vehiculo;
  estados: { ac?: Estado; wc?: Estado; luz?: Estado };
  modelo: Modelo;
  librea: Librea;
  /** Última lectura (seq y hora de recepción): anima el envío de datos en la vista "Instalación". */
  lectura?: { seq: number; recibida: string };
  stale?: boolean;
  /** Abre el editor de estilo (solo si el usuario puede editarlo). */
  onEstilo?: () => void;
}) {
  const [view, setView] = useState<TwinView>("exterior");
  const [rotate, setRotate] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const reducedMotion = useReducedMotion();
  const sectionRef = useRef<HTMLElement>(null);
  const api = useRef<TwinApi | null>(null);
  const puedeGirar = view === "exterior" && !reducedMotion;

  // Sincroniza el estado con la API Fullscreen (Esc o el botón del navegador también la cierran).
  useEffect(() => {
    const onChange = () => setExpanded(document.fullscreenElement === sectionRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  // Modo expandido sin API Fullscreen: Esc lo cierra.
  useEffect(() => {
    if (!expanded || document.fullscreenElement) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setExpanded(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded]);

  const toggleExpanded = async () => {
    const el = sectionRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else if (expanded) {
      setExpanded(false);
    } else if (document.fullscreenEnabled) {
      try {
        await el.requestFullscreen();
      } catch {
        setExpanded(true); // p. ej. bloqueado por permisos del iframe
      }
    } else {
      setExpanded(true);
    }
  };

  return (
    <section
      ref={sectionRef}
      aria-label="Gemelo digital"
      className={`overflow-hidden border-line bg-[#e9eff8] ${
        expanded ? "fixed inset-0 z-50 h-dvh w-screen" : "relative rounded-2xl border shadow-[var(--shadow-raised)]"
      }`}
    >
      {/* Móvil: encabezado y controles ARRIBA del lienzo (en escritorio y pantalla completa flotan encima). */}
      <header
        className={`pointer-events-none z-30 flex flex-wrap items-start justify-between gap-3 p-4 ${
          expanded ? "absolute inset-x-0 top-0" : "relative pb-0 sm:absolute sm:inset-x-0 sm:top-0 sm:pb-4"
        }`}
      >
        {/* Sobre el lienzo (escritorio y pantalla completa) va en vidrio: el texto no se pierde contra el modelo. */}
        <div className={`max-w-md ${expanded ? "glass rounded-xl px-3 py-2" : "sm:glass sm:rounded-xl sm:px-3 sm:py-2"}`}>
          <div className="flex items-center gap-2">
            <h2 className="text-[15px] font-semibold tracking-tight text-ink">
              Gemelo digital{expanded && busId ? ` · ${busId}` : ""}
            </h2>
            <LiveBadge stale={stale} sinDatos={!lectura} />
          </div>
          <p className="text-xs font-medium text-ink/80">{describirModelo(modelo)}</p>
          <p className={`text-xs text-muted ${expanded ? "" : "hidden sm:block"}`}>
            {view === "instalacion"
              ? expanded
                ? "Arduino UNO Q, sensores, FMS Gateway por CAN y alimentación de 24 V. Pasa el cursor por un equipo para ver su ficha"
                : "Arduino UNO Q, sensores y FMS Gateway. Pasa el cursor por un equipo o abre en pantalla completa para ver todo"
              : view === "interior"
              ? modelo.pisos === 2
                ? "Techo y costado retirados: se ve el piso superior y, por el costado, el inferior"
                : "Techo y costado retirados para ver el interior"
              : expanded
                ? "Arrastra para girar · rueda o pellizco para acercar"
                : "Arrastra para girar el modelo"}
          </p>
        </div>
        <div className="pointer-events-auto flex flex-wrap items-center gap-2">
          <Segmented options={VIEWS} value={view} onChange={setView} label="Vista del modelo" layoutId="twin-view" tono="glass" />
          {onEstilo && (
            <button
              onClick={onEstilo}
              title="Colores y estilo del autobús"
              className="glass min-h-10 rounded-xl px-3 text-sm font-medium text-ink transition-colors duration-200 hover:bg-white"
            >
              Estilo
            </button>
          )}
          {puedeGirar && (
            <button
              aria-pressed={rotate}
              onClick={() => setRotate((r) => !r)}
              className="glass min-h-10 rounded-xl px-3 text-sm font-medium text-ink transition-colors duration-200 hover:bg-white"
            >
              {rotate ? "Pausar giro" : "Girar"}
            </button>
          )}
          <ToolButton label={expanded ? "Salir de pantalla completa" : "Pantalla completa"} onClick={() => void toggleExpanded()}>
            {expanded ? <IconCollapse /> : <IconExpand />}
          </ToolButton>
        </div>
      </header>

      <BusTwin3D
        sensores={sensores}
        vehiculo={vehiculo}
        estados={estados}
        view={view}
        rotate={rotate}
        reducedMotion={reducedMotion}
        modelo={modelo}
        librea={librea}
        wheelZoom={expanded}
        apiRef={api}
        className={expanded ? "h-full w-full" : "h-[300px] w-full sm:h-[460px]"}
        lectura={lectura}
        stale={stale}
        calidad="estudio"
      />

      {/* Zoom y restablecer: siempre disponibles con botones (teclado y táctil). */}
      <div
        className={`glass absolute right-3 z-30 flex gap-1 rounded-xl p-1 ${
          expanded ? "bottom-3 flex-col" : "bottom-12 flex-row sm:bottom-3 sm:flex-col"
        }`}
      >
        <ToolButton label="Acercar" onClick={() => api.current?.zoom(0.8)} flat>
          <IconPlus />
        </ToolButton>
        <ToolButton label="Alejar" onClick={() => api.current?.zoom(1.25)} flat>
          <IconMinus />
        </ToolButton>
        <ToolButton label="Restablecer vista" onClick={() => api.current?.reset()} flat>
          <IconReset />
        </ToolButton>
      </div>

      <ul
        className={`pointer-events-none flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted ${
          expanded
            ? "glass absolute bottom-3 left-4 rounded-full px-3 py-1.5"
            : "relative px-4 pb-3 pt-1 sm:glass sm:absolute sm:bottom-3 sm:left-4 sm:rounded-full sm:px-3 sm:py-1.5"
        }`}
        aria-hidden
      >
        <Legend color="bg-ok" label="Normal" />
        <Legend color="bg-[#c2560f]" label="Atención" />
        <Legend color="bg-[#aab1ba]" label="Sin datos / no instalado" />
        {view === "instalacion" && (
          <>
            <Legend color="bg-[#7fe8ff]" label="Lectura de sensor" />
            <Legend color="bg-[#f5c542]" label="Firma HMAC" />
            <Legend color="bg-[#f08a4a]" label="CAN del FMS (solo escucha)" />
            <Legend color="bg-[#e5484d]" label="24 V → 5 V" />
          </>
        )}
      </ul>
    </section>
  );
}

function ToolButton({
  label,
  onClick,
  flat = false,
  children,
}: {
  label: string;
  onClick: () => void;
  flat?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      aria-label={label}
      title={label}
      className={`grid size-10 place-items-center text-ink transition-colors duration-200 ${
        flat ? "rounded-lg hover:bg-chrome/70" : "glass rounded-xl hover:bg-white"
      }`}
    >
      {children}
    </button>
  );
}

/** "En vivo" (pulso) / "Sin datos recientes" / "Esperando datos": de un vistazo, si lo que se ve es actual. */
function LiveBadge({ stale, sinDatos }: { stale: boolean; sinDatos: boolean }) {
  const [txt, cls, dot] = sinDatos
    ? ["Esperando datos", "text-muted", "bg-subtle"]
    : stale
      ? ["Sin datos recientes", "text-warn", "bg-warn"]
      : ["En vivo", "text-ok", "bg-ok live-dot text-ok"];
  return (
    <span className={`glass inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold ${cls}`}>
      <span aria-hidden className={`size-1.5 rounded-full ${dot}`} />
      {txt}
    </span>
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
