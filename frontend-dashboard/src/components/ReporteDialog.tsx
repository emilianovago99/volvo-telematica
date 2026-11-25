import { useEffect, useRef, useState } from "react";
import type { TipoResumen } from "../hooks/usePushNotificaciones";
import { descargar } from "../lib/alertFilters";

interface Reporte {
  asunto: string;
  texto: string;
  /** Versión HTML con la marca (la que ve quien abre el correo). El logo viaja adjunto como cid:logo. */
  html?: string;
  adjuntos: { nombre: string; contenido: string }[];
  destinatarios: number;
}

const TITULO: Record<TipoResumen, string> = {
  diario: "Resumen diario por correo",
  confiabilidad: "Reporte diario de confiabilidad",
};

/**
 * Vista previa del reporte por correo (backend-api/app/notifications/reportes.py): el mismo texto y los
 * mismos CSV adjuntos que llegan por correo, con la opción de descargarlos o de enviarlo ahora.
 */
export function ReporteDialog({ tipo, correo, onClose }: { tipo: TipoResumen; correo: boolean; onClose: () => void }) {
  const [reporte, setReporte] = useState<Reporte>();
  const [error, setError] = useState<string>();
  const [envio, setEnvio] = useState<"listo" | "enviando" | "enviado">("listo");
  const [vista, setVista] = useState<"correo" | "texto">("correo");
  const [alto, setAlto] = useState(600);
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    ref.current?.showModal();
    let activo = true;
    fetch(`/api/notificaciones/resumen?tipo=${tipo}`, { cache: "no-store" })
      .then(async (r) => {
        const d = await r.json().catch(() => null);
        if (!r.ok) throw new Error(typeof d?.detail === "string" ? d.detail : `Error ${r.status}`);
        if (activo) setReporte(d as Reporte);
      })
      .catch((e: unknown) => activo && setError(e instanceof Error ? e.message : "No se pudo generar el reporte"));
    return () => {
      activo = false;
    };
  }, [tipo]);

  const enviar = async () => {
    setEnvio("enviando");
    setError(undefined);
    try {
      const r = await fetch("/api/notificaciones/resumen", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tipo }),
      });
      const d = await r.json().catch(() => null);
      if (!r.ok) throw new Error(typeof d?.detail === "string" ? d.detail : `Error ${r.status}`);
      setEnvio("enviado");
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo enviar");
      setEnvio("listo");
    }
  };

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-labelledby="reporte-titulo"
      className="w-[min(46rem,calc(100vw-2rem))] rounded-2xl border border-line bg-surface p-0 text-ink shadow-[0_24px_64px_rgb(16_24_40/0.25)] backdrop:bg-ink/40"
    >
      <div className="flex max-h-[85dvh] flex-col">
        <header className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
          <div className="min-w-0">
            <h2 id="reporte-titulo" className="text-base font-semibold">{TITULO[tipo]}</h2>
            <p className="mt-0.5 text-sm text-muted">{reporte ? reporte.asunto : "Generando con los datos actuales…"}</p>
          </div>
          <button
            onClick={() => ref.current?.close()}
            aria-label="Cerrar"
            className="grid size-8 shrink-0 place-items-center rounded-md text-muted hover:bg-canvas hover:text-ink"
          >
            ✕
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-auto px-5 py-4">
          {error && !reporte && <p role="alert" className="text-sm font-medium text-bad">{error}</p>}
          {reporte?.html && (
            <div role="group" aria-label="Vista" className="mb-3 inline-flex rounded-lg bg-chrome p-0.5 text-xs font-medium">
              {(["correo", "texto"] as const).map((v) => (
                <button
                  key={v}
                  onClick={() => setVista(v)}
                  aria-pressed={vista === v}
                  className={`h-7 rounded-md px-3 ${vista === v ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"}`}
                >
                  {v === "correo" ? "Como correo" : "Solo texto"}
                </button>
              ))}
            </div>
          )}
          {reporte?.html && vista === "correo" ? (
            // Sin scripts: solo se permite leer su alto para ajustar el marco y abrir los enlaces en otra pestaña.
            <iframe
              title={`Vista previa: ${reporte.asunto}`}
              sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
              srcDoc={reporte.html.replaceAll("cid:logo", `${location.origin}/icon-192.png`)}
              onLoad={(e) => setAlto(Math.max(300, e.currentTarget.contentDocument?.documentElement.scrollHeight ?? 600))}
              style={{ height: alto }}
              className="w-full rounded-lg border border-line"
            />
          ) : (
            reporte && <pre className="whitespace-pre-wrap break-words font-sans text-sm leading-relaxed text-ink">{reporte.texto}</pre>
          )}
        </div>

        {reporte && (
          <footer className="space-y-3 border-t border-line px-5 py-4">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted">Adjuntos:</span>
              {reporte.adjuntos.map((a) => (
                <button
                  key={a.nombre}
                  onClick={() => descargar(a.nombre, "﻿" + a.contenido)}
                  className="h-8 rounded-lg border border-line bg-surface px-3 text-xs font-medium text-ink hover:bg-canvas"
                >
                  ↓ {a.nombre}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-muted">
                {correo && reporte.destinatarios > 0
                  ? `Se envía solo cada mañana a ${reporte.destinatarios} ${reporte.destinatarios === 1 ? "destinatario" : "destinatarios"}.`
                  : "El correo no está configurado en el servidor: aquí puedes ver y descargar el reporte."}
              </p>
              {correo && reporte.destinatarios > 0 && (
                <button
                  onClick={() => void enviar()}
                  disabled={envio !== "listo"}
                  className="h-9 rounded-lg bg-accent px-4 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-60"
                >
                  {envio === "enviado" ? "Enviado" : envio === "enviando" ? "Enviando…" : "Enviar ahora"}
                </button>
              )}
            </div>
            {error && <p role="alert" className="text-xs font-medium text-bad">{error}</p>}
          </footer>
        )}
      </div>
    </dialog>
  );
}
