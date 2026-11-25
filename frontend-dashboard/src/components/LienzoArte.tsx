import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { Modelo } from "../lib/flota";
import { ARTE_MAX_CHARS } from "../lib/validate";

/** Resolución del arte: cubre el costado completo, del faldón al techo (≈ 5:1, como el autobús). */
export const ARTE_W = 1280;
export const ARTE_H = 256;
const MAX_IMAGEN_BYTES = 8 * 1024 * 1024;
const DESHACER_MAX = 20;
const EXPORTAR_CADA_MS = 150;

type Herramienta = "pincel" | "borrador" | "texto" | "imagen";

const HERRAMIENTAS: { id: Herramienta; label: string; ayuda: string }[] = [
  { id: "pincel", label: "Pincel", ayuda: "Dibuja a mano alzada" },
  { id: "borrador", label: "Borrador", ayuda: "Borra partes del dibujo" },
  { id: "texto", label: "Texto", ayuda: "Escribe y haz clic donde va" },
  { id: "imagen", label: "Imagen", ayuda: "Sube un logo y haz clic donde va" },
];

/**
 * Editor del arte del costado: pincel, borrador, texto e imagen (logo), con deshacer.
 * Debajo se dibuja una guía del costado derecho (ventanas y llantas) para ubicarse; la guía no se guarda.
 * Cada trazo se exporta como PNG y se ve al instante en el autobús 3D.
 *
 * Seguridad: una imagen subida nunca se guarda tal cual: se dibuja en el lienzo y se vuelve a exportar como
 * PNG (sin metadatos ni contenido que no sea píxeles). El servidor vuelve a validar firma y tamaño.
 */
export function LienzoArte({
  value,
  onChange,
  modelo,
  alta,
  baja,
  sugeridos,
}: {
  value: string | null | undefined;
  onChange: (arte: string | null) => void;
  modelo: Modelo;
  alta: string;
  baja: string;
  sugeridos: string[];
}) {
  const lienzo = useRef<HTMLCanvasElement>(null);
  const guia = useRef<HTMLCanvasElement>(null);
  const fantasma = useRef<HTMLCanvasElement>(null);
  const exportado = useRef<string | null>(null);
  const deshacer = useRef<ImageData[]>([]);
  const trazo = useRef<{ x: number; y: number } | null>(null);
  const ultimaExportacion = useRef(0);

  const [herramienta, setHerramienta] = useState<Herramienta>("pincel");
  const [color, setColor] = useState("#ffffff");
  const [grosor, setGrosor] = useState(14);
  const [texto, setTexto] = useState("");
  const [tamTexto, setTamTexto] = useState(64);
  const [imagen, setImagen] = useState<HTMLImageElement | null>(null);
  const [tamImagen, setTamImagen] = useState(140);
  const [aviso, setAviso] = useState<string>();
  const [puedeDeshacer, setPuedeDeshacer] = useState(false);

  // Guía del costado derecho (la cara de las puertas): pintura, ventanas y llantas, en las mismas proporciones
  // que el plano del arte en el 3D (lib: BusTwin3D → ArteCostado).
  useEffect(() => {
    const ctx = guia.current?.getContext("2d");
    if (!ctx) return;
    const halfL = modelo.largo / 2;
    const dd = modelo.pisos === 2;
    const top = dd ? 4.0 : 3.0;
    const y0 = 0.32;
    const y1 = top - 0.06;
    const L = modelo.largo - 0.3;
    const X = (x: number) => ((x + L / 2) / L) * ARTE_W;
    const Y = (y: number) => ((y1 - y) / (y1 - y0)) * ARTE_H;
    ctx.clearRect(0, 0, ARTE_W, ARTE_H);
    ctx.fillStyle = alta;
    ctx.fillRect(0, 0, ARTE_W, ARTE_H);
    ctx.fillStyle = baja;
    ctx.fillRect(0, Y(1.0), ARTE_W, ARTE_H - Y(1.0));
    ctx.fillStyle = "rgb(15 22 27 / 0.55)";
    const ventanas: [number, number][] = dd ? [[1.25, 2.0], [2.45, 3.65]] : [[1.25, 2.6]];
    for (const [a, b] of ventanas) ctx.fillRect(X(-halfL + 0.5), Y(b), X(halfL - 2.0) - X(-halfL + 0.5), Y(a) - Y(b));
    const ejes = [halfL - 2.9, ...(modelo.ejes === 3 ? [-(halfL - 3.7), -(halfL - 2.35)] : [-(halfL - 2.6)])];
    ctx.fillStyle = "rgb(20 22 26 / 0.85)";
    for (const x of ejes) {
      ctx.beginPath();
      ctx.ellipse(X(x), Y(0.5), (X(0.5) - X(0)) * 1.05, Y(0) - Y(0.5), 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = "rgb(255 255 255 / 0.6)";
    ctx.font = "600 18px system-ui, sans-serif";
    ctx.fillText("← atrás", 12, ARTE_H - 10);
    ctx.textAlign = "right";
    ctx.fillText("frente →", ARTE_W - 12, ARTE_H - 10);
    ctx.textAlign = "left";
  }, [modelo, alta, baja]);

  // Cargar el arte guardado (o vaciar) cuando cambia desde fuera (no por nuestros propios trazos).
  useEffect(() => {
    if ((value ?? null) === exportado.current) return;
    const ctx = lienzo.current?.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, ARTE_W, ARTE_H);
    deshacer.current = [];
    setPuedeDeshacer(false);
    exportado.current = value ?? null;
    if (!value) return;
    const img = new Image();
    img.onload = () => ctx.drawImage(img, 0, 0, ARTE_W, ARTE_H);
    img.src = value;
  }, [value]);

  const ctx = () => lienzo.current?.getContext("2d") ?? null;

  const guardarDeshacer = () => {
    const c = ctx();
    if (!c) return;
    deshacer.current.push(c.getImageData(0, 0, ARTE_W, ARTE_H));
    if (deshacer.current.length > DESHACER_MAX) deshacer.current.shift();
    setPuedeDeshacer(true);
  };

  const exportar = () => {
    const c = ctx();
    const el = lienzo.current;
    if (!c || !el) return;
    const datos = c.getImageData(0, 0, ARTE_W, ARTE_H).data;
    let vacio = true;
    for (let i = 3; i < datos.length; i += 4) {
      if (datos[i] !== 0) {
        vacio = false;
        break;
      }
    }
    const url = vacio ? null : el.toDataURL("image/png");
    setAviso(url && url.length > ARTE_MAX_CHARS ? "El arte es muy pesado para guardarse: simplifícalo o usa una imagen más pequeña." : undefined);
    exportado.current = url;
    onChange(url);
  };

  const punto = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * ARTE_W, y: ((e.clientY - r.top) / r.height) * ARTE_H };
  };

  const pintarTexto = (c: CanvasRenderingContext2D, x: number, y: number) => {
    c.font = `700 ${tamTexto}px system-ui, "Segoe UI", sans-serif`;
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillStyle = color;
    c.fillText(texto, x, y);
  };

  const pintarImagen = (c: CanvasRenderingContext2D, img: HTMLImageElement, x: number, y: number) => {
    const h = tamImagen;
    const w = (img.naturalWidth / img.naturalHeight) * h;
    c.drawImage(img, x - w / 2, y - h / 2, w, h);
  };

  const dibujarFantasma = (p: { x: number; y: number } | null) => {
    const f = fantasma.current?.getContext("2d");
    if (!f) return;
    f.clearRect(0, 0, ARTE_W, ARTE_H);
    if (!p) return;
    f.globalAlpha = 0.6;
    if (herramienta === "texto" && texto.trim()) pintarTexto(f, p.x, p.y);
    if (herramienta === "imagen" && imagen) pintarImagen(f, imagen, p.x, p.y);
    if (herramienta === "pincel" || herramienta === "borrador") {
      f.globalAlpha = 1;
      f.strokeStyle = "rgb(255 255 255 / 0.9)";
      f.lineWidth = 1.5;
      f.beginPath();
      f.arc(p.x, p.y, grosor / 2, 0, Math.PI * 2);
      f.stroke();
    }
    f.globalAlpha = 1;
  };

  const alPresionar = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const c = ctx();
    if (!c) return;
    const p = punto(e);
    if (herramienta === "texto") {
      if (!texto.trim()) return setAviso("Escribe primero el texto.");
      guardarDeshacer();
      pintarTexto(c, p.x, p.y);
      return exportar();
    }
    if (herramienta === "imagen") {
      if (!imagen) return setAviso("Sube primero una imagen.");
      guardarDeshacer();
      pintarImagen(c, imagen, p.x, p.y);
      return exportar();
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    guardarDeshacer();
    trazo.current = p;
    c.globalCompositeOperation = herramienta === "borrador" ? "destination-out" : "source-over";
    c.fillStyle = color;
    c.beginPath();
    c.arc(p.x, p.y, grosor / 2, 0, Math.PI * 2);
    c.fill();
  };

  const alMover = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const p = punto(e);
    dibujarFantasma(p);
    const c = ctx();
    const prev = trazo.current;
    if (!c || !prev) return;
    c.strokeStyle = color;
    c.lineWidth = grosor;
    c.lineCap = "round";
    c.lineJoin = "round";
    c.beginPath();
    c.moveTo(prev.x, prev.y);
    c.lineTo(p.x, p.y);
    c.stroke();
    trazo.current = p;
    // Vista previa en vivo mientras se dibuja (acotada para no saturar).
    if (performance.now() - ultimaExportacion.current > EXPORTAR_CADA_MS) {
      ultimaExportacion.current = performance.now();
      exportar();
    }
  };

  const alSoltar = () => {
    const c = ctx();
    if (!trazo.current || !c) return;
    trazo.current = null;
    c.globalCompositeOperation = "source-over";
    exportar();
  };

  const subirImagen = (archivo: File | undefined) => {
    if (!archivo) return;
    if (!/^image\/(png|jpeg|webp)$/.test(archivo.type)) return setAviso("Usa una imagen PNG, JPG o WebP.");
    if (archivo.size > MAX_IMAGEN_BYTES) return setAviso("La imagen pesa más de 8 MB.");
    const url = URL.createObjectURL(archivo);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      setImagen(img);
      setHerramienta("imagen");
      setAviso(undefined);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      setAviso("No se pudo leer la imagen.");
    };
    img.src = url;
  };

  const botonHerr = (activo: boolean) =>
    `min-h-8 rounded-md px-2.5 text-sm font-medium transition-colors ${activo ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"}`;

  return (
    <div className="space-y-3">
      <div role="group" aria-label="Herramienta" className="inline-flex flex-wrap gap-1 rounded-lg bg-canvas p-1">
        {HERRAMIENTAS.map((h) => (
          <button
            key={h.id}
            type="button"
            title={h.ayuda}
            aria-pressed={herramienta === h.id}
            onClick={() => setHerramienta(h.id)}
            className={botonHerr(herramienta === h.id)}
          >
            {h.label}
          </button>
        ))}
      </div>

      {/* Lienzo: guía (no se guarda) + dibujo + vista fantasma del texto/imagen/pincel */}
      <div className="overflow-x-auto rounded-lg border border-line">
        <div className="relative w-[200%] min-w-[640px] touch-none select-none" style={{ aspectRatio: `${ARTE_W} / ${ARTE_H}` }}>
          <canvas ref={guia} width={ARTE_W} height={ARTE_H} className="absolute inset-0 size-full" aria-hidden />
          <canvas
            ref={lienzo}
            width={ARTE_W}
            height={ARTE_H}
            className="absolute inset-0 size-full cursor-crosshair"
            aria-label="Lienzo del arte del costado"
            onPointerDown={alPresionar}
            onPointerMove={alMover}
            onPointerUp={alSoltar}
            onPointerCancel={alSoltar}
            onPointerLeave={() => dibujarFantasma(null)}
          />
          <canvas ref={fantasma} width={ARTE_W} height={ARTE_H} className="pointer-events-none absolute inset-0 size-full" aria-hidden />
        </div>
      </div>
      <p className="text-xs text-muted">Desliza para ver todo el costado. La guía (ventanas y llantas) no se guarda.</p>

      {/* Opciones de la herramienta */}
      {herramienta !== "borrador" && (
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Color del trazo">
          {sugeridos.slice(0, 16).map((c) => (
            <button
              key={c}
              type="button"
              aria-label={c}
              aria-pressed={c === color}
              onClick={() => setColor(c)}
              className={`size-7 rounded-md border ${c === color ? "border-accent ring-2 ring-accent/50" : "border-line"}`}
              style={{ background: c }}
            />
          ))}
          <label className="ml-1 flex items-center gap-1.5 text-xs text-muted">
            Otro
            <input
              type="text"
              value={color}
              maxLength={7}
              spellCheck={false}
              onChange={(e) => /^#[0-9a-f]{6}$/i.test(e.target.value) && setColor(e.target.value.toLowerCase())}
              className="h-7 w-20 rounded-md border border-line px-1.5 font-mono text-xs uppercase"
            />
          </label>
        </div>
      )}

      {(herramienta === "pincel" || herramienta === "borrador") && (
        <label className="block text-xs text-muted">
          Grosor: {grosor}px
          <input type="range" min={2} max={80} value={grosor} onChange={(e) => setGrosor(Number(e.target.value))} className="mt-1 w-full" />
        </label>
      )}

      {herramienta === "texto" && (
        <div className="space-y-2">
          <input
            value={texto}
            maxLength={40}
            onChange={(e) => setTexto(e.target.value)}
            placeholder="Ej. Ruta 12 · Torreón"
            aria-label="Texto"
            className="h-9 w-full rounded-md border border-line px-2 text-sm"
          />
          <label className="block text-xs text-muted">
            Tamaño: {tamTexto}px
            <input type="range" min={20} max={200} value={tamTexto} onChange={(e) => setTamTexto(Number(e.target.value))} className="mt-1 w-full" />
          </label>
        </div>
      )}

      {herramienta === "imagen" && (
        <div className="space-y-2">
          <label className="inline-flex h-9 cursor-pointer items-center rounded-lg border border-line px-3 text-sm font-medium hover:bg-canvas">
            {imagen ? "Cambiar imagen" : "Subir imagen o logo"}
            <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(e) => subirImagen(e.target.files?.[0])} />
          </label>
          {imagen && (
            <label className="block text-xs text-muted">
              Tamaño: {tamImagen}px de alto
              <input type="range" min={30} max={ARTE_H} value={tamImagen} onChange={(e) => setTamImagen(Number(e.target.value))} className="mt-1 w-full" />
            </label>
          )}
          <p className="text-xs text-muted">PNG con fondo transparente se ve mejor. Haz clic en el lienzo para colocarla (puedes repetirla).</p>
        </div>
      )}

      {aviso && (
        <p role="status" className="rounded-lg bg-warn-soft px-3 py-2 text-xs text-warn">
          {aviso}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={!puedeDeshacer}
          onClick={() => {
            const c = ctx();
            const ultimo = deshacer.current.pop();
            if (!c || !ultimo) return;
            c.putImageData(ultimo, 0, 0);
            setPuedeDeshacer(deshacer.current.length > 0);
            exportar();
          }}
          className="h-8 rounded-md border border-line px-3 text-sm font-medium hover:bg-canvas disabled:opacity-40"
        >
          Deshacer
        </button>
        <button
          type="button"
          disabled={!value}
          onClick={() => {
            const c = ctx();
            if (!c) return;
            guardarDeshacer();
            c.clearRect(0, 0, ARTE_W, ARTE_H);
            exportar();
          }}
          className="h-8 rounded-md px-3 text-sm font-medium text-bad hover:bg-bad-soft disabled:opacity-40"
        >
          Borrar todo
        </button>
      </div>
    </div>
  );
}
