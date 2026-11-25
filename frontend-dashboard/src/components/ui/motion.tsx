// Piezas de movimiento compartidas (motion/react). Todo respeta "reducir movimiento" por el MotionConfig de
// main.tsx: con la preferencia activa, las transformaciones se omiten y los números saltan al valor final.
import { animate, motion, useMotionValue, useReducedMotion, useTransform, type Variants } from "motion/react";
import { useEffect, type ReactNode } from "react";

/** Entrada escalonada de una lista de tarjetas: el contenedor orquesta, cada hijo usa `itemReveal`. */
export const listReveal: Variants = {
  hidden: {},
  shown: { transition: { staggerChildren: 0.045, delayChildren: 0.02 } },
};
export const itemReveal: Variants = {
  hidden: { opacity: 0, y: 10 },
  shown: { opacity: 1, y: 0, transition: { type: "spring", stiffness: 420, damping: 36 } },
};

/**
 * Número que se desliza al nuevo valor (lecturas en vivo). `decimales` fija el formato; si el valor no es
 * numérico (p. ej. "Abierta"), se muestra tal cual.
 */
export function AnimatedNumber({ value, decimales = 0, className }: { value: string; decimales?: number; className?: string }) {
  const n = Number(value.replace(",", "."));
  const numerico = value.trim() !== "" && Number.isFinite(n);
  const reduce = useReducedMotion();
  const mv = useMotionValue(numerico ? n : 0);
  const texto = useTransform(mv, (v) => v.toLocaleString("es-MX", { minimumFractionDigits: decimales, maximumFractionDigits: decimales }));

  useEffect(() => {
    if (!numerico) return;
    if (reduce) {
      mv.set(n);
      return;
    }
    const c = animate(mv, n, { type: "spring", stiffness: 140, damping: 22 });
    return () => c.stop();
  }, [n, numerico, reduce, mv]);

  if (!numerico) return <span className={className}>{value}</span>;
  return <motion.span className={className}>{texto}</motion.span>;
}

export interface SegmentedOption<T extends string> {
  id: T;
  label: ReactNode;
  /** Conteo opcional junto a la etiqueta. */
  n?: number;
}

/**
 * Control segmentado con indicador que se desliza entre opciones (layoutId compartido).
 * `tono`: "glass" sobre el lienzo 3D, "solid" sobre la página.
 */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  layoutId,
  tono = "solid",
  size = "md",
}: {
  options: SegmentedOption<T>[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  /** Único por instancia en la página. */
  layoutId: string;
  tono?: "glass" | "solid";
  size?: "sm" | "md";
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={`relative inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-xl p-1 ${
        tono === "glass" ? "glass" : "border border-line bg-chrome/60"
      }`}
    >
      {options.map((o) => {
        const activo = o.id === value;
        return (
          <button
            key={o.id}
            aria-pressed={activo}
            onClick={() => onChange(o.id)}
            className={`relative isolate inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg font-medium transition-colors duration-200 ${
              size === "sm" ? "min-h-7 px-2.5 text-xs" : "min-h-8 px-3 text-sm"
            } ${activo ? "text-white" : "text-muted hover:text-ink"}`}
          >
            {activo && (
              <motion.span
                layoutId={layoutId}
                aria-hidden
                className="absolute inset-0 -z-10 rounded-lg bg-accent shadow-[0_1px_2px_rgb(11_27_63/0.2),0_4px_12px_-4px_rgb(29_78_216/0.6)]"
              />
            )}
            {o.label}
            {o.n !== undefined && <span className={`tabular ${activo ? "text-white/85" : "text-subtle"}`}>{o.n}</span>}
          </button>
        );
      })}
    </div>
  );
}
