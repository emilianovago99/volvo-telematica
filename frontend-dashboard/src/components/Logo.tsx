// Logo de Linked Buses — propuesta C "Ruta circular": una lista enlazada circular (anillo con flecha y nodos)
// que también es una ruta de autobús, con un autobús de frente al centro. Colores: docs/design-system.md.
import type { SVGProps } from "react";

type P = SVGProps<SVGSVGElement> & { titulo?: string };

const REY = "#1d4ed8";
const CIELO = "#0ea5e9";
const CIELO_CLARO = "#7dd3fc";
const MARINO = "#0b1b3f";

/** Ícono (cuadro azul rey): barra superior, favicon, ícono de app. Se lee bien desde 20 px. */
export function LogoIcono({ titulo, width = 32, height = 32, ...p }: P) {
  return (
    <svg
      viewBox="0 0 120 120"
      width={width}
      height={height}
      role={titulo ? "img" : undefined}
      aria-label={titulo}
      aria-hidden={titulo ? undefined : true}
      {...p}
    >
      <rect width="120" height="120" rx="28" fill={REY} />
      <path d="M75.7 22 A40 40 0 1 1 44.3 22" fill="none" stroke={CIELO_CLARO} strokeWidth="9" strokeLinecap="round" />
      <path d="M37 17 L47 21 L42 30" fill="none" stroke={CIELO_CLARO} strokeWidth="9" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="42" y="42" width="36" height="38" rx="8" fill="#ffffff" />
      <rect x="47" y="47" width="26" height="14" rx="3" fill={REY} />
    </svg>
  );
}

/** Marca completa (anillo con nodos y autobús), sobre fondo claro u oscuro. Para tamaños grandes. */
export function LogoMarca({ titulo, oscuro = false, width = 96, height = 96, ...p }: P & { oscuro?: boolean }) {
  const anillo = oscuro ? "#38bdf8" : CIELO;
  const cuerpo = oscuro ? "#60a5fa" : REY;
  const fondo = oscuro ? MARINO : "#ffffff";
  return (
    <svg
      viewBox="0 0 120 120"
      width={width}
      height={height}
      role={titulo ? "img" : undefined}
      aria-label={titulo}
      aria-hidden={titulo ? undefined : true}
      {...p}
    >
      <path d="M75.7 16.8 A46 46 0 1 1 44.3 16.8" fill="none" stroke={anillo} strokeWidth="7" strokeLinecap="round" />
      <path d="M38.5 12.4 L47 15.5 L42.5 23.3" fill="none" stroke={anillo} strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="14" cy="60" r="7.5" fill={cuerpo} stroke={fondo} strokeWidth="3" />
      <circle cx="75.7" cy="103.2" r="7.5" fill={cuerpo} stroke={fondo} strokeWidth="3" />
      <rect x="38" y="36" width="44" height="46" rx="9" fill={cuerpo} />
      <rect x="44" y="42" width="32" height="17" rx="3" fill={oscuro ? MARINO : "#ffffff"} />
      <circle cx="48" cy="71" r="3.5" fill={oscuro ? "#ffffff" : "#bae6fd"} />
      <circle cx="72" cy="71" r="3.5" fill={oscuro ? "#ffffff" : "#bae6fd"} />
      <rect x="42" y="82" width="8" height="6" rx="2" fill={oscuro ? "#ffffff" : MARINO} />
      <rect x="70" y="82" width="8" height="6" rx="2" fill={oscuro ? "#ffffff" : MARINO} />
    </svg>
  );
}
