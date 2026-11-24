import { IconWarning } from "./icons";

export type UnitStatus = "normal" | "atencion" | "sin_datos";

const STATUS: Record<UnitStatus, { label: string; cls: string; dot: string }> = {
  normal: { label: "Normal", cls: "bg-ok-soft text-ok", dot: "bg-ok" },
  atencion: { label: "Atención", cls: "bg-warn-soft text-warn", dot: "" },
  sin_datos: { label: "Sin datos", cls: "bg-canvas text-muted", dot: "bg-subtle" },
};

/** Chip de estado: color + texto (+ triángulo en "Atención"), nunca solo color. */
export function StatusChip({ status }: { status: UnitStatus }) {
  const s = STATUS[status];
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ${s.cls}`}>
      {status === "atencion" ? (
        <IconWarning width={12} height={12} />
      ) : (
        <span className={`size-1.5 rounded-full ${s.dot}`} aria-hidden />
      )}
      {s.label}
    </span>
  );
}
