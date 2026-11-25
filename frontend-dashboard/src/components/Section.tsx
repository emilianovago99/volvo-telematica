import type { ReactNode } from "react";

/** Tarjeta de sección: título + metadato opcional (conteo) + acción a la derecha. */
export function Section({
  title,
  meta,
  action,
  children,
  className = "",
}: {
  title: string;
  meta?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`card ${className}`}>
      <header className="flex flex-wrap items-center justify-between gap-3 px-5 pt-4 pb-3">
        <div className="flex items-center gap-2.5">
          <span aria-hidden className="h-4 w-1 rounded-full bg-linear-to-b from-accent to-sky" />
          <h2 className="text-[15px] font-semibold tracking-tight text-ink">{title}</h2>
          {meta}
        </div>
        {action}
      </header>
      <div className="px-5 pb-5">{children}</div>
    </section>
  );
}

/** Etiqueta de campo o encabezado de columna (12 px, sin mayúsculas forzadas). */
export function Label({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <span className={`text-xs font-medium text-muted ${className}`}>{children}</span>;
}

/** Conteo pequeño junto a un título. */
export function Count({ n, label }: { n: number; label: string }) {
  return (
    <span className="tabular rounded-full bg-chrome px-2 py-0.5 text-xs font-semibold text-muted" aria-label={`${n} ${label}`}>
      {n}
    </span>
  );
}
