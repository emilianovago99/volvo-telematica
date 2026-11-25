import {
  AdaptiveDpr,
  ContactShadows,
  Environment,
  Grid,
  Html,
  Lightformer,
  Line,
  OrbitControls,
  PerformanceMonitor,
  RoundedBox,
  useTexture,
} from "@react-three/drei";
import { Bloom, EffectComposer, SMAA, ToneMapping } from "@react-three/postprocessing";
import { ToneMappingMode } from "postprocessing";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import {
  createContext,
  Suspense,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
} from "react";
import { CanvasTexture, Shape, SRGBColorSpace, Texture, Vector3, type Mesh, type MeshBasicMaterial, type MeshStandardMaterial } from "three";
import logoUrl from "../assets/gatos-negros.jpg";
import { LIBREAS, MODELOS, type Librea, type Modelo } from "../lib/flota";
import { THRESHOLDS, estadoSensor, estadoZona, formatValor, sensorMeta, tieneSensor, type Estado, type SensorKey } from "../lib/sensors";
import type { Sensores, Vehiculo } from "../types/telemetry";

/**
 * Gemelo digital de un autobús foráneo Volvo 9800 (4x2 / 6x2, un piso) o 9800 DD (dos pisos), modelado
 * de forma procedural (sin modelos externos: el CSP solo permite recursos propios).
 *  - La geometría (largo, ejes, pisos, puertas) sale del MODELO de la unidad (lib/flota.ts).
 *  - Los colores, franjas, escudo y rotulación salen de la LIBREA de su empresa (lib/flota.ts).
 *  - Vista interior: se retiran techo y costado derecho para ver asientos, cabina del sanitario (puerta y
 *    nivel), ductos de A/C y luminarias, que reaccionan a los sensores instalados.
 *  - Vista instalación: el Arduino UNO Q, cada sensor en su punto de montaje y el cableado; con cada lectura
 *    real un pulso viaja del sensor al Arduino y de ahí, por la antena, al servidor.
 * Ejes: +x = frente, +y = arriba, +z = costado derecho (puertas). Unidades en metros.
 */

export type TwinView = "exterior" | "interior" | "instalacion";
/** Controles imperativos de la cámara, para los botones fuera del lienzo. */
export interface TwinApi {
  zoom: (factor: number) => void; // < 1 acerca, > 1 aleja
  reset: () => void; // vuelve al encuadre de la vista actual
}
const MIN_DIST = 5;
const MAX_DIST = 34;
type V3 = [number, number, number];
type Range = [number, number];

const W = 2.5;
const HALF_W = W / 2;

// ---------------------------------------------------------------- Geometría por modelo
interface Geo {
  modelo: Modelo;
  halfL: number;
  dd: boolean;
  /** Alturas: faldón, cintura, ventanas del piso inferior, techo y pisos (deck/up* solo en dos pisos). */
  Y: { skirt: number; belt: number; win0: number; win1: number; top: number; floor: number; deck: number; up0: number; up1: number };
  wheelsX: number[];
  wheelGaps: Range[];
  doors: Range[]; // costado derecho
  pillars: number[];
  rows: number[]; // filas de asientos del piso inferior
  rows2: number[]; // filas del piso superior (DD)
  stairs?: Range; // escalera junto a la puerta central (DD)
  cabin: { x0: number; x1: number; hinge: number };
  driverX: number;
  ceiling: number; // altura del techo interior donde van ductos y luminarias
}

function makeGeo(modelo: Modelo): Geo {
  const halfL = modelo.largo / 2;
  const dd = modelo.pisos === 2;
  const top = dd ? 4.0 : 3.0;
  const Y = dd
    ? { skirt: 0.32, belt: 1.0, win0: 1.25, win1: 2.0, top, floor: 0.75, deck: 2.3, up0: 2.45, up1: 3.65 }
    : { skirt: 0.32, belt: 1.0, win0: 1.25, win1: 2.6, top, floor: 0.75, deck: 0, up0: 0, up1: 0 };

  // Voladizo delantero de foráneo: el eje delantero queda detrás de la puerta.
  const front = halfL - 2.9;
  const rear = modelo.ejes === 3 ? [-(halfL - 3.7), -(halfL - 2.35)] : [-(halfL - 2.6)];
  const wheelsX = [front, ...rear];
  const wheelGaps: Range[] = wheelsX.map((x) => [x - 0.62, x + 0.62]);

  const doors: Range[] = [[halfL - 1.55, halfL - 0.6]];
  let stairs: Range | undefined;
  if (dd) {
    doors.push([halfL - 6.0, halfL - 5.0]); // puerta central del DD
    stairs = [halfL - 6.3, halfL - 4.7];
  }

  const inDoor = (x: number, m = 0.45) => doors.some(([a, b]) => x > a - m && x < b + m);
  const pillars: number[] = [];
  for (let x = -halfL + 0.8; x < halfL - 2.0; x += 1.45) if (!inDoor(x, 0.1)) pillars.push(Number(x.toFixed(2)));

  const rows: number[] = [];
  for (let x = -halfL + 2.0; x <= halfL - 2.25; x += 0.85) rows.push(Number(x.toFixed(2)));
  const rows2: number[] = [];
  if (dd) for (let x = -halfL + 0.7; x <= halfL - 0.9; x += 0.85) rows2.push(Number(x.toFixed(2)));

  return {
    modelo,
    halfL,
    dd,
    Y,
    wheelsX,
    wheelGaps,
    doors,
    pillars,
    rows: dd ? rows.filter((x) => !stairs || x < stairs[0] - 0.3 || x > stairs[1] + 0.3) : rows,
    rows2,
    stairs,
    cabin: { x0: -halfL + 0.08, x1: -halfL + 1.5, hinge: -halfL + 0.8 },
    driverX: halfL - 1.0,
    ceiling: top,
  };
}

const GeoCtx = createContext<Geo>(makeGeo(MODELOS["9800-4x2"]));
const LibreaCtx = createContext<Librea>(LIBREAS.generica);
const useGeo = () => useContext(GeoCtx);
const useLibrea = () => useContext(LibreaCtx);

// ---------------------------------------------------------------- Colores fijos (interior y estados)
const C = {
  chassis: "#2e333a",
  tire: "#1d2126",
  floor: "#4a5058",
  seat: "#35505c",
  wcWall: "#e7ebee",
  level: "#1d4ed8", // = --color-accent (indicador de nivel)
  ok: "#1a6b40", // = --color-ok
  warn: "#c2560f", // naranja: se distingue del dorado y del azul de las libreas; ≥ 3:1 sobre el fondo
  idle: "#aab1ba",
};

const stateColor = (e: Estado | undefined) => (e === undefined ? C.idle : e === "atencion" ? C.warn : C.ok);
const stateText = (e: Estado | undefined) =>
  e === undefined ? "sin datos" : e === "atencion" ? "requiere atención" : "normal";

function camaras(g: Geo): Record<TwinView, { pos: Vector3; look: Vector3 }> {
  const d = g.halfL * 1.7;
  return {
    exterior: { pos: new Vector3(d, 5.2 + (g.dd ? 1.2 : 0), d), look: new Vector3(0, g.Y.top / 2, 0) },
    interior: { pos: new Vector3(3, 10.5 + (g.dd ? 1.8 : 0), 9 + (g.halfL - 6)), look: new Vector3(-0.3, g.dd ? 2.4 : 1.1, 0) },
    // Desde el frente derecho y arriba: se ven el gabinete del Arduino, la charola de cables y los sensores.
    instalacion: { pos: new Vector3(g.halfL * 0.72, 7.2 + (g.dd ? 1.5 : 0), 6.4), look: new Vector3(0.4, g.dd ? 2.6 : 1.7, -0.4) },
  };
}

// ---------------------------------------------------------------- Primitivas
interface BoxProps {
  p: V3;
  s: V3;
  color: string;
  rough?: number;
  metal?: number;
  emissive?: string;
  glow?: number;
  opacity?: number;
}

function B({ p, s, color, rough = 0.6, metal = 0.05, emissive, glow = 0, opacity }: BoxProps) {
  return (
    <mesh position={p}>
      <boxGeometry args={s} />
      <meshStandardMaterial
        color={color}
        roughness={rough}
        metalness={metal}
        emissive={emissive ?? "#000000"}
        emissiveIntensity={glow}
        transparent={opacity !== undefined}
        opacity={opacity ?? 1}
        depthWrite={opacity === undefined}
      />
    </mesh>
  );
}

/** Caja que ocupa un rango en x e y sobre un plano lateral z. */
function Panel({ x, y, z, d = 0.06, ...rest }: { x: Range; y: Range; z: number; d?: number } & Omit<BoxProps, "p" | "s">) {
  return <B p={[(x[0] + x[1]) / 2, (y[0] + y[1]) / 2, z]} s={[x[1] - x[0], y[1] - y[0], d]} {...rest} />;
}

/** Pintura metalizada. */
const paint = (color: string) => ({ color, rough: 0.35, metal: 0.25 });

function Glass(props: { x: Range; y: Range; z: number }) {
  const l = useLibrea();
  return <Panel {...props} d={0.04} color={l.vidrio} rough={0.08} metal={0.4} opacity={0.62} />;
}

/** Divide [from, to] quitando los huecos dados (ruedas, puertas). */
function segments(from: number, to: number, gaps: Range[]): Range[] {
  const out: Range[] = [];
  let cur = from;
  for (const [a, b] of [...gaps].sort((g, h) => g[0] - h[0])) {
    if (a > cur) out.push([cur, a]);
    cur = Math.max(cur, b);
  }
  if (cur < to) out.push([cur, to]);
  return out;
}

// ---------------------------------------------------------------- Carrocería
/** Banda de ventanas con pilares entre y0 y y1. */
function WindowBand({ z, y, gaps }: { z: number; y: Range; gaps: Range[] }) {
  const g = useGeo();
  const l = useLibrea();
  const inGap = (x: number) => gaps.some(([a, b]) => x > a - 0.1 && x < b + 0.1);
  return (
    <>
      {segments(-g.halfL, g.halfL, gaps).map((r) => (
        <Glass key={`g${r[0]}`} x={r} y={y} z={z} />
      ))}
      {g.pillars.filter((x) => !inGap(x)).map((x) => (
        <Panel key={`p${x}`} x={[x - 0.05, x + 0.05]} y={y} z={z} d={0.08} color={l.trim} />
      ))}
    </>
  );
}

/** Franjas diagonales (librea Omnibus): suben hacia atrás sin pasar sobre los huecos de las ruedas. */
function Franjas({ z }: { z: number }) {
  const g = useGeo();
  const l = useLibrea();
  const shapes = useMemo(() => {
    if (!l.franjas) return [];
    const rearGapMax = Math.max(...g.wheelGaps.filter(([, b]) => b < 0).map(([, b]) => b));
    const y0 = g.Y.skirt + 0.04;
    const y1 = g.Y.win0 - 0.1;
    const dx = -2.2; // desplazamiento hacia atrás de la parte alta
    // El borde trasero debe cruzar x = rearGapMax ya por encima de la cintura (fuera del hueco de la rueda).
    const x0Min = rearGapMax - (dx * (g.Y.belt - y0)) / (y1 - y0) + 0.12;
    const sign = z > 0 ? 1 : -1; // el costado izquierdo se dibuja girado 180°: se invierte x
    return l.franjas.map((color, i) => {
      const x0 = x0Min + i * 0.75;
      const t = 0.55;
      const s = new Shape();
      s.moveTo(sign * x0, y0);
      s.lineTo(sign * (x0 + t), y0);
      s.lineTo(sign * (x0 + t + dx), y1);
      s.lineTo(sign * (x0 + dx), y1);
      s.closePath();
      return { shape: s, color };
    });
  }, [g, l, z]);
  return (
    <group position={[0, 0, z + Math.sign(z) * 0.036]} rotation={[0, z > 0 ? 0 : Math.PI, 0]}>
      {shapes.map(({ shape, color }, i) => (
        <mesh key={i}>
          <shapeGeometry args={[shape]} />
          <meshStandardMaterial color={color} roughness={0.4} metalness={0.2} polygonOffset polygonOffsetFactor={-1} />
        </mesh>
      ))}
    </group>
  );
}

function Side({ z, doors, cut }: { z: number; doors: Range[]; cut: boolean }) {
  const g = useGeo();
  const l = useLibrea();
  const { Y, halfL } = g;
  const out = Math.sign(z) * 0.035;
  const skirt = segments(-halfL, halfL, [...g.wheelGaps, ...doors]);
  const belt = segments(-halfL, halfL, doors);
  const lineaY: Range = l.linea.altura === "alta" ? [Y.win0 - 0.07, Y.win0 - 0.03] : [Y.belt + 0.05, Y.belt + 0.15];
  const doorTop = cut ? Y.win0 : Y.win1;
  return (
    <group>
      {skirt.map((r) => (
        <Panel key={`s${r[0]}`} x={r} y={[Y.skirt, Y.belt]} z={z} {...paint(l.baja)} />
      ))}
      {belt.map((r) => (
        <Panel key={`b${r[0]}`} x={r} y={[Y.belt, Y.win0]} z={z} {...paint(l.baja)} />
      ))}
      {/* Línea a lo largo del costado */}
      {belt.map((r) => (
        <Panel key={`l${r[0]}`} x={r} y={lineaY} z={z + out} d={0.01} color={l.linea.color} rough={0.4} />
      ))}
      <Franjas z={z} />
      {!cut && (
        <>
          <WindowBand z={z} y={[Y.win0, Y.win1]} gaps={doors} />
          {g.dd ? (
            <>
              <Panel x={[-halfL, halfL]} y={[Y.win1, Y.up0]} z={z} {...paint(l.alta)} />
              <WindowBand z={z} y={[Y.up0, Y.up1]} gaps={[]} />
              <Panel x={[-halfL, halfL]} y={[Y.up1, Y.top]} z={z} {...paint(l.alta)} />
            </>
          ) : (
            <Panel x={[-halfL, halfL]} y={[Y.win1, Y.top]} z={z} {...paint(l.alta)} />
          )}
        </>
      )}
      {/* Puertas de doble hoja (en vista interior se recortan a la altura de la cintura) */}
      {doors.map(([a, b]) => {
        const mid = (a + b) / 2;
        return (
          <group key={`d${a}`}>
            <Glass x={[a + 0.03, b - 0.03]} y={[Y.skirt + 0.04, doorTop]} z={z} />
            <Panel x={[mid - 0.03, mid + 0.03]} y={[Y.skirt + 0.04, doorTop]} z={z + out / 2} d={0.03} color={l.trim} />
            <Panel x={[a, b]} y={[Y.skirt, Y.skirt + 0.06]} z={z} d={0.08} color={l.trim} />
          </group>
        );
      })}
    </group>
  );
}

function Front() {
  const g = useGeo();
  const l = useLibrea();
  const { Y } = g;
  const x = g.halfL;
  const glass = { color: l.vidrio, rough: 0.08, metal: 0.4, opacity: 0.5 };
  const mirrorY = g.dd ? 2.3 : 2.45;
  return (
    <group>
      <B p={[x, (Y.skirt + 1.1) / 2, 0]} s={[0.06, 1.1 - Y.skirt, W]} {...paint(l.baja)} />
      <B p={[x + 0.04, 0.42, 0]} s={[0.1, 0.2, W + 0.04]} {...paint(l.baja)} />
      {g.dd ? (
        <>
          {/* Parabrisas inferior, franja entre pisos con letrero y parabrisas panorámico superior */}
          <B p={[x, 1.6, 0]} s={[0.04, 1.0, W - 0.12]} {...glass} />
          <B p={[x, (2.1 + Y.up0) / 2, 0]} s={[0.06, Y.up0 - 2.1, W]} {...paint(l.alta)} />
          <B p={[x + 0.035, 2.27, 0]} s={[0.01, 0.14, 1.6]} color="#111" emissive={l.letrero} glow={0.9} />
          <B p={[x, (Y.up0 + Y.top - 0.15) / 2, 0]} s={[0.04, Y.top - 0.15 - Y.up0, W - 0.12]} {...glass} />
          <B p={[x, Y.top - 0.075, 0]} s={[0.06, 0.15, W]} {...paint(l.alta)} />
        </>
      ) : (
        <>
          <B p={[x, (1.1 + Y.top - 0.26) / 2, 0]} s={[0.04, Y.top - 0.26 - 1.1, W - 0.12]} {...glass} />
          <B p={[x, Y.top - 0.13, 0]} s={[0.06, 0.26, W]} color={l.trim} />
          <B p={[x + 0.035, Y.top - 0.13, 0]} s={[0.01, 0.14, 1.6]} color="#111" emissive={l.letrero} glow={0.9} />
        </>
      )}
      {/* Faros */}
      {[-0.85, 0.85].map((z) => (
        <B key={z} p={[x + 0.035, 0.72, z]} s={[0.02, 0.14, 0.34]} color="#ffffff" emissive="#fff8e0" glow={0.8} />
      ))}
      <B p={[x + 0.035, Y.belt + 0.1, 0]} s={[0.01, 0.1, W]} color={l.linea.color} />
      {/* Espejos retrovisores colgantes */}
      {[-1, 1].map((side) => (
        <group key={side}>
          <B p={[x + 0.2, mirrorY + 0.35, side * 1.2]} s={[0.4, 0.04, 0.04]} color={l.trim} />
          <B p={[x + 0.4, mirrorY, side * 1.32]} s={[0.05, 0.7, 0.04]} color={l.trim} />
          <B p={[x + 0.4, mirrorY - 0.45, side * 1.32]} s={[0.08, 0.5, 0.2]} color={l.trim} rough={0.4} />
        </group>
      ))}
    </group>
  );
}

function Rear() {
  const g = useGeo();
  const l = useLibrea();
  const { Y } = g;
  const x = -g.halfL;
  const winY = g.dd ? 3.2 : 2.25;
  return (
    <group>
      <B p={[x, (Y.skirt + Y.win0) / 2, 0]} s={[0.06, Y.win0 - Y.skirt, W]} {...paint(l.baja)} />
      <B p={[x, (Y.win0 + Y.top) / 2, 0]} s={[0.06, Y.top - Y.win0, W]} {...paint(l.alta)} />
      <B p={[x - 0.035, winY, 0]} s={[0.02, 0.6, 1.4]} color={l.vidrio} rough={0.08} metal={0.4} opacity={0.6} />
      {[-0.95, 0.95].map((z) => (
        <B key={z} p={[x - 0.035, 0.85, z]} s={[0.02, 0.36, 0.16]} color="#5a0d0d" emissive="#e02020" glow={0.7} />
      ))}
      <B p={[x - 0.04, 0.42, 0]} s={[0.1, 0.2, W + 0.04]} {...paint(l.baja)} />
    </group>
  );
}

function Roof({ ac }: { ac: Estado | undefined }) {
  const g = useGeo();
  const l = useLibrea();
  const top = g.Y.top;
  return (
    <group>
      <RoundedBox args={[g.halfL * 2 + 0.02, 0.16, W + 0.02]} radius={0.07} smoothness={3} position={[0, top + 0.06, 0]}>
        <meshStandardMaterial color={l.alta} roughness={0.35} metalness={0.25} />
      </RoundedBox>
      {/* Equipo de A/C en techo, con franja de estado */}
      <RoundedBox args={[2.8, 0.38, 1.7]} radius={0.1} smoothness={3} position={[0.6, top + 0.33, 0]}>
        <meshStandardMaterial color={l.aire} roughness={0.4} metalness={0.2} />
      </RoundedBox>
      {[-0.35, 0, 0.35].map((z) => (
        <B key={z} p={[0.6, top + 0.525, z]} s={[2.3, 0.01, 0.16]} color={l.trim} />
      ))}
      <B p={[0.6, top + 0.16, 0]} s={[2.86, 0.05, 1.76]} color={stateColor(ac)} emissive={stateColor(ac)} glow={0.5} />
    </group>
  );
}

function Wheels() {
  const g = useGeo();
  const l = useLibrea();
  return (
    <group>
      {g.wheelsX.flatMap((x) =>
        [-1, 1].map((side) => {
          const z = side * (HALF_W - 0.14);
          return (
            <group key={`${x}${side}`} position={[x, 0.5, z]} rotation={[Math.PI / 2, 0, 0]}>
              <mesh>
                <cylinderGeometry args={[0.5, 0.5, 0.3, 32]} />
                <meshStandardMaterial color={C.tire} roughness={0.9} />
              </mesh>
              <mesh>
                <cylinderGeometry args={[0.28, 0.28, 0.32, 24]} />
                <meshStandardMaterial color={l.rin} roughness={0.25} metalness={0.5} />
              </mesh>
            </group>
          );
        }),
      )}
    </group>
  );
}

// ---------------------------------------------------------------- Escudo y rotulación
/**
 * Escudo de los Gatos Negros como calcomanía circular (solo libreas con `escudo`). circleGeometry mapea
 * la imagen cuadrada a su círculo inscrito, así que las esquinas blancas del JPG quedan fuera.
 */
function Logos() {
  const g = useGeo();
  const map = useTexture(logoUrl);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 4;
  const x = -g.halfL * 0.25;
  const logos: { p: V3; r: number; ry: number }[] = [
    { p: [x, 0.66, HALF_W + 0.04], r: 0.3, ry: 0 },
    { p: [x, 0.66, -HALF_W - 0.04], r: 0.3, ry: Math.PI },
    { p: [-g.halfL - 0.04, 1.35, 0], r: 0.42, ry: -Math.PI / 2 },
  ];
  return (
    <group>
      {logos.map(({ p, r, ry }) => (
        <mesh key={p.join()} position={p} rotation={[0, ry, 0]}>
          <circleGeometry args={[r, 48]} />
          <meshStandardMaterial map={map} roughness={0.5} polygonOffset polygonOffsetFactor={-1} />
        </mesh>
      ))}
    </group>
  );
}

/**
 * Rotulación "VOLVO" en letras espaciadas, dibujada en un canvas en tiempo de ejecución (sin archivos
 * externos ni el emblema oficial). Para usar el logotipo oficial, reemplazar esta textura por una imagen
 * en src/assets/ cargada con useTexture, como el escudo de los Gatos Negros.
 */
const WORDMARK_ASPECT = 1024 / 160;

function useWordmarkTexture(color: string): CanvasTexture {
  const texture = useMemo(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1024;
    canvas.height = 160;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = color;
    ctx.font = "600 112px Georgia, 'Times New Roman', serif";
    ctx.textBaseline = "middle";
    const letras = [..."VOLVO"];
    const gap = 70; // espaciado amplio entre letras
    const anchos = letras.map((l) => ctx.measureText(l).width);
    let x = (canvas.width - anchos.reduce((a, b) => a + b, 0) - gap * (letras.length - 1)) / 2;
    letras.forEach((l, i) => {
      ctx.fillText(l, x, canvas.height / 2 + 6);
      x += anchos[i] + gap;
    });
    const t = new CanvasTexture(canvas);
    t.colorSpace = SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  }, [color]);
  useEffect(() => () => texture.dispose(), [texture]);
  return texture;
}

function Wordmarks() {
  const g = useGeo();
  const l = useLibrea();
  const map = useWordmarkTexture(l.rotulacion);
  const xSide = g.halfL - 4.25; // entre la zona central y el eje delantero
  const marks: { p: V3; w: number; ry: number }[] = [
    { p: [g.halfL + 0.045, 0.85, 0], w: 1.1, ry: Math.PI / 2 }, // frente, sobre la defensa
    { p: [xSide, 0.66, HALF_W + 0.04], w: 1.3, ry: 0 },
    { p: [xSide, 0.66, -HALF_W - 0.04], w: 1.3, ry: Math.PI },
    { p: [-g.halfL - 0.045, l.escudo ? 1.86 : 1.35, 0], w: 0.9, ry: -Math.PI / 2 }, // trasera
  ];
  return (
    <group>
      {marks.map(({ p, w, ry }) => (
        <mesh key={p.join()} position={p} rotation={[0, ry, 0]}>
          <planeGeometry args={[w, w / WORDMARK_ASPECT]} />
          <meshStandardMaterial map={map} transparent alphaTest={0.3} roughness={0.4} metalness={0.3} polygonOffset polygonOffsetFactor={-1} />
        </mesh>
      ))}
    </group>
  );
}

// ---------------------------------------------------------------- Arte del costado (dibujo, logo, texto)
/** Textura a partir de un PNG en data URL (null mientras carga o si no hay arte). */
function useTexturaArte(url: string | undefined): Texture | null {
  const [tex, setTex] = useState<Texture | null>(null);
  useEffect(() => {
    if (!url) {
      setTex((t) => {
        t?.dispose();
        return null;
      });
      return;
    }
    let vigente = true;
    const img = new Image();
    img.onload = () => {
      if (!vigente) return;
      const t = new Texture(img);
      t.colorSpace = SRGBColorSpace;
      t.anisotropy = 4;
      t.needsUpdate = true;
      setTex((anterior) => {
        anterior?.dispose();
        return t;
      });
    };
    img.src = url;
    return () => {
      vigente = false;
    };
  }, [url]);
  useEffect(() => () => tex?.dispose(), [tex]);
  return tex;
}

/**
 * El arte cubre el costado completo (del faldón al techo) en ambos lados. En el izquierdo el plano está girado:
 * el arte se lee igual de los dos lados (como la rotulación real de un autobús).
 */
function ArteCostado({ cortado }: { cortado: boolean }) {
  const g = useGeo();
  const l = useLibrea();
  const tex = useTexturaArte(l.arte);
  if (!tex) return null;
  const L = g.halfL * 2 - 0.3;
  const y0 = g.Y.skirt;
  const y1 = g.Y.top - 0.06;
  const h = y1 - y0;
  const lados: { z: number; ry: number }[] = [{ z: -HALF_W - 0.035, ry: Math.PI }];
  if (!cortado) lados.push({ z: HALF_W + 0.035, ry: 0 });
  return (
    <>
      {lados.map(({ z, ry }) => (
        <mesh key={z} position={[0, y0 + h / 2, z]} rotation={[0, ry, 0]} renderOrder={2}>
          <planeGeometry args={[L, h]} />
          <meshStandardMaterial
            map={tex}
            transparent
            alphaTest={0.02}
            roughness={0.45}
            metalness={0.1}
            depthWrite={false}
            polygonOffset
            polygonOffsetFactor={-2}
          />
        </mesh>
      ))}
    </>
  );
}

// ---------------------------------------------------------------- Interior
function Seat({ x, z, y, driver = false }: { x: number; z: number; y: number; driver?: boolean }) {
  const l = useLibrea();
  const w = driver ? 0.5 : 0.42;
  const color = driver ? l.trim : C.seat;
  return (
    <group position={[x, y, z]}>
      <B p={[0, 0.2, 0]} s={[0.08, 0.4, 0.08]} color={l.trim} />
      <B p={[0, 0.45, 0]} s={[0.44, 0.1, w]} color={color} rough={0.85} />
      <B p={[-0.2, 0.8, 0]} s={[0.08, 0.65, w]} color={color} rough={0.85} />
    </group>
  );
}

const freeOf = (ranges: Range[], x: number, m = 0.45) => !ranges.some(([a, b]) => x > a - m && x < b + m);

// ---------------------------------------------------------------- Pasajeros
const SKIN = ["#f1c9a5", "#d9a47e", "#b97f57", "#8d5a3b", "#5f3b26"];
const ROPA = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#6250d6", "#3b424c", "#e7ebee", "#8a5700", "#0b6b7d"];
const PANTS = ["#23272e", "#2f3b52", "#4a5058", "#5b4636", "#1f2d3d"];
const HAIR = ["#1d1a17", "#3b2a1e", "#6b4a2b", "#a07a4f", "#c9c9c9"];

/** Número pseudoaleatorio estable en [0, 1) a partir de un texto (mismo asiento → misma persona). */
function azar(clave: string): number {
  let h = 2166136261;
  for (let i = 0; i < clave.length; i++) h = Math.imul(h ^ clave.charCodeAt(i), 16777619);
  return ((h >>> 0) % 10000) / 10000;
}
const elegir = <T,>(lista: T[], clave: string) => lista[Math.floor(azar(clave) * lista.length)];

/**
 * Ocupación estimada por el CO₂ de la cabina (cada persona exhala CO₂): ~420 ppm (aire exterior) → casi
 * vacío; ≥ 1400 ppm → lleno. Sin sensor de CO₂: ocupación media. Es una aproximación visual, no un conteo.
 */
function ocupacion(sensores?: Sensores): number {
  const co2 = sensores?.cabina_co2_ppm;
  if (co2 == null) return 0.55;
  return Math.min(0.95, Math.max(0.08, (co2 - 420) / 1000));
}

/** Persona sentada mirando hacia el frente del autobús (+x), sobre un asiento en (x, y, z). */
function Pasajero({ x, z, y, clave }: { x: number; z: number; y: number; clave: string }) {
  const piel = elegir(SKIN, `${clave}p`);
  const ropa = elegir(ROPA, `${clave}r`);
  const pantalon = elegir(PANTS, `${clave}b`);
  const pelo = elegir(HAIR, `${clave}h`);
  const alto = 0.92 + azar(`${clave}a`) * 0.14; // estatura sentada ligeramente distinta
  const giro = (azar(`${clave}g`) - 0.5) * 0.5; // algunos voltean un poco a la ventana o al pasillo
  return (
    <group position={[x, y, z]}>
      {/* Muslos sobre el cojín y piernas hacia el piso */}
      <B p={[0.06, 0.55, 0]} s={[0.4, 0.12, 0.3]} color={pantalon} rough={0.9} />
      <B p={[0.25, 0.27, 0]} s={[0.12, 0.46, 0.26]} color={pantalon} rough={0.9} />
      <B p={[0.29, 0.03, 0]} s={[0.2, 0.06, 0.26]} color="#16181b" />
      {/* Torso apoyado en el respaldo y brazos */}
      <group scale={[1, alto, 1]}>
        <B p={[-0.07, 0.86, 0]} s={[0.22, 0.52, 0.34]} color={ropa} rough={0.85} />
        <B p={[0.02, 0.78, 0.2]} s={[0.3, 0.09, 0.08]} color={ropa} rough={0.85} />
        <B p={[0.02, 0.78, -0.2]} s={[0.3, 0.09, 0.08]} color={ropa} rough={0.85} />
      </group>
      {/* Cabeza y cabello */}
      <group position={[-0.05, 0.86 + 0.26 * alto + 0.14, 0]} rotation={[0, giro, 0]}>
        <mesh>
          <sphereGeometry args={[0.11, 14, 12]} />
          <meshStandardMaterial color={piel} roughness={0.7} />
        </mesh>
        <mesh position={[-0.02, 0.04, 0]} scale={[1, 0.75, 1]}>
          <sphereGeometry args={[0.112, 14, 12, 0, Math.PI * 2, 0, Math.PI / 2]} />
          <meshStandardMaterial color={pelo} roughness={0.9} />
        </mesh>
      </group>
    </group>
  );
}

/** Asiento con pasajero o sin él, según la ocupación. */
function AsientoConPasajero({ x, z, y, clave, ocup }: { x: number; z: number; y: number; clave: string; ocup: number }) {
  return (
    <>
      <Seat x={x} z={z} y={y} />
      {ocup > 0 && azar(clave) < ocup && <Pasajero x={x} z={z} y={y} clave={clave} />}
    </>
  );
}

function Cabin({ sensores, wc }: { sensores?: Sensores; wc: Estado | undefined }) {
  const g = useGeo();
  const { Y } = g;
  const { x0, x1, hinge } = g.cabin;
  const abierta = sensores?.wc_puerta_abierta ?? false;
  const pct = sensores?.wc_nivel_pct;
  const conTanque = pct != null; // el tubo de nivel solo existe si el sensor está instalado
  const nivel = pct == null ? 0 : Math.min(100, Math.max(0, pct)) / 100;
  const nivelBajo = pct != null && pct < THRESHOLDS.wc_nivel_min_pct;
  const h = Math.min(1.8, (g.dd ? Y.deck - 0.1 : 2.55) - Y.floor);
  const zAisle = -0.15;
  const tubeH = 0.9;
  return (
    <group>
      {/* Pared hacia el pasillo (parte fija) y pared frontal */}
      <B p={[(x0 + hinge) / 2, Y.floor + h / 2, zAisle]} s={[hinge - x0, h, 0.05]} color={C.wcWall} />
      <B p={[x1, Y.floor + h / 2, (-HALF_W + 0.06 + zAisle) / 2]} s={[0.05, h, zAisle + HALF_W - 0.06]} color={C.wcWall} />
      {/* Franja de estado sobre la cabina */}
      <B p={[(x0 + x1) / 2, Y.floor + h + 0.03, zAisle]} s={[x1 - x0, 0.05, 0.07]} color={stateColor(wc)} emissive={stateColor(wc)} glow={0.5} />
      {/* Puerta con bisagra en el lado frontal: gira hacia el pasillo cuando está abierta */}
      <group position={[x1, Y.floor, zAisle]} rotation={[0, abierta ? 1.2 : 0, 0]}>
        <B p={[-0.35, h / 2, 0]} s={[0.68, h - 0.04, 0.04]} color="#dde3e8" />
        <B p={[-0.6, h / 2, 0.04]} s={[0.04, 0.16, 0.03]} color="#16181b" />
      </group>
      {/* Inodoro */}
      <B p={[x0 + 0.5, Y.floor + 0.22, -0.8]} s={[0.5, 0.44, 0.38]} color="#ffffff" rough={0.3} />
      {/* Indicador del nivel del tanque (tubo translúcido con llenado) */}
      {conTanque && (
        <group position={[x0 + 0.4, Y.floor + 0.6, zAisle + 0.06]}>
          <mesh position={[0, tubeH / 2, 0]}>
            <cylinderGeometry args={[0.075, 0.075, tubeH, 20]} />
            <meshStandardMaterial color="#ffffff" transparent opacity={0.35} depthWrite={false} />
          </mesh>
          {nivel > 0 && (
            <mesh position={[0, (tubeH * nivel) / 2, 0]}>
              <cylinderGeometry args={[0.065, 0.065, tubeH * nivel, 20]} />
              <meshStandardMaterial
                color={nivelBajo ? C.warn : C.level}
                emissive={nivelBajo ? C.warn : C.level}
                emissiveIntensity={0.25}
              />
            </mesh>
          )}
        </group>
      )}
    </group>
  );
}

function Interior({
  sensores,
  estados,
  view,
}: {
  sensores?: Sensores;
  estados: { ac?: Estado; wc?: Estado; luz?: Estado };
  view: TwinView;
}) {
  const g = useGeo();
  const l = useLibrea();
  const { Y, halfL } = g;
  const L = halfL * 2;
  // Intensidad de las luminarias proporcional a la lectura de luz (0–400 lx → tenue–plena).
  const lux = sensores?.luz_interior_lux;
  const light = lux == null ? 0.15 : Math.min(1.6, Math.max(0.05, lux / 250));
  // Unidad sin sensores del sanitario: no se dibuja la cabina y hay más asientos.
  const conSanitario =
    tieneSensor(sensores, "wc_nivel_pct") || tieneSensor(sensores, "wc_puerta_abierta") || tieneSensor(sensores, "wc_agua_pct");
  const conExtintor = tieneSensor(sensores, "extintor_presion_ok");
  // En "instalación" se retiran los pasajeros para que se vea el equipo.
  const ocup = view === "instalacion" ? 0 : ocupacion(sensores);
  const ceil = g.ceiling;
  const lightXs = [-L / 4, 0, L / 4];
  return (
    <group>
      {/* Chasis bajo el piso y piso */}
      <B p={[0, (Y.skirt + Y.floor - 0.1) / 2, 0]} s={[L - 0.12, Y.floor - 0.1 - Y.skirt, W - 0.12]} color={C.chassis} />
      <B p={[0, Y.floor - 0.05, 0]} s={[L - 0.1, 0.1, W - 0.1]} color={C.floor} rough={0.9} />
      <B p={[0, Y.floor + 0.002, 0.05]} s={[L - 2.5, 0.005, 0.5]} color="#5b626b" rough={0.9} />

      {/* Asientos del piso inferior (en el costado derecho se dejan libres puertas y escalera) */}
      {g.rows.map((x) =>
        [-0.97, -0.52].map((z) => <AsientoConPasajero key={`l${x}${z}`} clave={`${g.modelo.id}l${x}${z}`} ocup={ocup} x={x} z={z} y={Y.floor} />),
      )}
      {g.rows
        .filter((x) => freeOf(g.doors, x) && (!g.stairs || freeOf([g.stairs], x, 0.3)))
        .map((x) =>
          [0.52, 0.97].map((z) => <AsientoConPasajero key={`r${x}${z}`} clave={`${g.modelo.id}r${x}${z}`} ocup={ocup} x={x} z={z} y={Y.floor} />),
        )}

      {/* Piso superior (DD): losa, escalera y asientos */}
      {g.dd && (
        <>
          <B p={[0, Y.deck - 0.05, 0]} s={[L - 0.3, 0.1, W - 0.1]} color={C.floor} rough={0.9} />
          {g.stairs &&
            [0, 1, 2, 3, 4, 5].map((i) => (
              <B
                key={i}
                p={[g.stairs![0] + 0.2 + i * 0.22, Y.floor + 0.12 + i * ((Y.deck - Y.floor) / 6), 0.75]}
                s={[0.24, 0.08, 0.7]}
                color="#6b7280"
              />
            ))}
          {g.rows2.map((x) =>
            [-0.97, -0.52].map((z) => <AsientoConPasajero key={`u${x}${z}`} clave={`${g.modelo.id}u${x}${z}`} ocup={ocup} x={x} z={z} y={Y.deck} />),
          )}
          {g.rows2
            .filter((x) => !g.stairs || freeOf([g.stairs], x, 0.3))
            .map((x) =>
              [0.52, 0.97].map((z) => <AsientoConPasajero key={`v${x}${z}`} clave={`${g.modelo.id}v${x}${z}`} ocup={ocup} x={x} z={z} y={Y.deck} />),
            )}
          {/* Luminarias del piso inferior */}
          {[-0.45, 0.45].map((z) => (
            <B key={`li${z}`} p={[0, Y.deck - 0.13, z]} s={[L - 2.6, 0.03, 0.08]} color="#fff6df" emissive="#ffe9b0" glow={light} />
          ))}
        </>
      )}

      {/* Puesto de conducción (el chofer siempre va en su lugar) */}
      <Seat x={g.driverX} z={-0.62} y={Y.floor} driver />
      {view !== "instalacion" && <Pasajero x={g.driverX} z={-0.62} y={Y.floor} clave="chofer" />}
      <B p={[halfL - 0.38, Y.floor + 0.5, -0.55]} s={[0.45, 0.5, 1.1]} color={l.trim} />
      <mesh position={[halfL - 0.67, Y.floor + 0.88, -0.62]} rotation={[0, Math.PI / 2, 0.45]}>
        <torusGeometry args={[0.2, 0.025, 10, 28]} />
        <meshStandardMaterial color="#111418" />
      </mesh>
      <B p={[halfL - 1.45, Y.floor + 0.65, -0.7]} s={[0.03, 1.3, 1.0]} color={l.vidrio} opacity={0.3} rough={0.1} />

      {/* Extintor junto al puesto de conducción (solo si su sensor está instalado) */}
      {conExtintor && sensores && (
        <group position={[g.driverX - 0.25, Y.floor, -1.02]}>
          <mesh position={[0, 0.3, 0]}>
            <cylinderGeometry args={[0.09, 0.09, 0.6, 20]} />
            <meshStandardMaterial
              color="#c81e1e"
              roughness={0.35}
              emissive={stateColor(estadoSensor("extintor_presion_ok", sensores))}
              emissiveIntensity={0.15}
            />
          </mesh>
          <B p={[0, 0.66, 0]} s={[0.06, 0.12, 0.06]} color={l.trim} />
        </group>
      )}

      {conSanitario ? (
        <Cabin sensores={sensores} wc={estados.wc} />
      ) : (
        [g.cabin.x1 - 0.25, g.cabin.x0 + 0.55].map((x) =>
          [-0.97, -0.52].map((z) => <AsientoConPasajero key={`t${x}${z}`} clave={`${g.modelo.id}t${x}${z}`} ocup={ocup} x={x} z={z} y={Y.floor} />),
        )
      )}

      {/* Ductos/portaequipaje de A/C con difusores coloreados por estado */}
      {[-0.98, 0.98].map((z) => (
        <group key={z}>
          <B p={[0, ceil - 0.14, z]} s={[L - 2.6, 0.14, 0.3]} color="#dfe3e7" />
          <B
            p={[0, ceil - 0.215, z - Math.sign(z) * 0.12]}
            s={[L - 2.8, 0.015, 0.05]}
            color={stateColor(estados.ac)}
            emissive={stateColor(estados.ac)}
            glow={0.6}
          />
        </group>
      ))}

      {/* Luminarias de techo */}
      {[-0.45, 0.45].map((z) => (
        <B key={z} p={[0, ceil - 0.05, z]} s={[L - 2.4, 0.04, 0.1]} color="#fff6df" emissive="#ffe9b0" glow={light} />
      ))}
      {view !== "exterior" &&
        lightXs.map((x) => <pointLight key={x} position={[x, ceil - 0.5, 0]} intensity={light * 2} distance={5} color="#ffe9b0" />)}
    </group>
  );
}

/** Escotilla de emergencia en el techo; se levanta cuando el sensor indica "abierta". */
function EmergencyHatch({ abierta }: { abierta: boolean }) {
  const g = useGeo();
  const estado: Estado = abierta ? "atencion" : "normal";
  return (
    <group position={[-2.3, g.Y.top + 0.15, 0.45]} rotation={[0, 0, abierta ? 0.6 : 0]}>
      <B p={[-0.45, 0.03, 0]} s={[0.9, 0.06, 0.8]} color="#d8dde2" />
      <B p={[-0.45, 0.065, 0]} s={[0.92, 0.012, 0.82]} color={stateColor(estado)} emissive={stateColor(estado)} glow={0.4} />
    </group>
  );
}

// ---------------------------------------------------------------- Instalación: Arduino UNO Q, sensores y cableado
/**
 * Dónde y con qué hardware se monta cada sensor del catálogo (edge-device/README.md; los marcados como
 * sugeridos aún no están en el prototipo). Nada se conecta al OBD ni a la red CAN interna: los datos del autobús
 * se leen del FMS Gateway de Volvo en solo escucha (docs/conexion-can.md).
 */
interface PuntoSensor {
  id: string;
  keys: SensorKey[];
  nombre: string;
  hw: string;
  montaje: string;
  p: V3;
}

function puntosSensores(g: Geo): PuntoSensor[] {
  const ceil = g.ceiling;
  const fl = g.Y.floor;
  const { x0, x1 } = g.cabin;
  const zA = -0.15; // pared de la cabina del sanitario hacia el pasillo
  return [
    { id: "ac", keys: ["ac_temp_c"], nombre: "Temperatura del A/C", hw: "DS18B20 (sonda digital)",
      montaje: "Sonda adherida a la rejilla del difusor", p: [0, ceil - 0.3, -0.84] },
    { id: "wc_nivel", keys: ["wc_nivel_pct"], nombre: "Agua limpia del sanitario", hw: "HC-SR04 (ultrasónico)",
      montaje: "Sobre la tapa del tanque de agua limpia, sin perforar", p: [x0 + 0.4, fl + 1.62, zA + 0.06] },
    { id: "wc_puerta", keys: ["wc_puerta_abierta"], nombre: "Puerta del sanitario", hw: "HW-201 (infrarrojo)",
      montaje: "En el marco, apuntando a la hoja de la puerta", p: [x1, fl + 1.05, zA + 0.08] },
    { id: "wc_agua", keys: ["wc_agua_pct"], nombre: "Agua del lavabo", hw: "XKC-Y25 (capacitivo, sugerido)",
      montaje: "Por fuera del depósito, sin contacto con el agua", p: [x0 + 0.95, fl + 0.55, -1.05] },
    { id: "luz", keys: ["luz_interior_lux"], nombre: "Iluminación interior", hw: "BH1750 (I²C)",
      montaje: "Junto al plafón", p: [Math.min(2.8, g.halfL - 2.2), ceil - 0.12, 0.45] },
    { id: "cabina", keys: ["cabina_temp_c", "cabina_humedad_pct", "cabina_co2_ppm"], nombre: "Ambiente de cabina",
      hw: "SCD41 (CO₂, temperatura, humedad; sugerido)", montaje: "Techo, al centro del pasillo", p: [-g.halfL * 0.25, ceil - 0.12, 0] },
    { id: "extintor", keys: ["extintor_presion_ok"], nombre: "Presión del extintor", hw: "Interruptor de presión (sugerido)",
      montaje: "En el manómetro del extintor", p: [g.driverX - 0.25, fl + 0.72, -1.0] },
    { id: "salida", keys: ["salida_emergencia_abierta"], nombre: "Salida de emergencia", hw: "Reed switch (sugerido)",
      montaje: "Marco de la escotilla del techo", p: [-2.75, ceil - 0.05, 0.45] },
  ];
}

/** Gabinete técnico detrás del conductor (en el DD, bajo la losa del piso superior). */
function posArduino(g: Geo): V3 {
  return [g.halfL - 1.95, (g.dd ? g.Y.deck : g.ceiling) - 0.38, -0.98];
}

/** Ruta del cable: del Arduino sube a la charola del techo (costado izquierdo), corre a lo largo y baja al sensor. */
function rutaCable(g: Geo, a: V3, s: V3): V3[] {
  const bandeja = (g.dd ? g.Y.deck : g.ceiling) - 0.1;
  const zB = -1.19; // pegada a la pared izquierda, por fuera del ducto de A/C (z −1.13 a −0.83)
  return [s, [s[0], bandeja, s[2]], [s[0], bandeja, zB], [a[0], bandeja, zB], [a[0], a[1] + 0.05, a[2]]];
}

/** Punto a una fracción f (0–1) de la longitud de una polilínea. */
function enRuta(puntos: V3[], f: number, out: Vector3): Vector3 {
  const seg: number[] = [];
  let total = 0;
  for (let i = 1; i < puntos.length; i++) {
    const d = Math.hypot(puntos[i][0] - puntos[i - 1][0], puntos[i][1] - puntos[i - 1][1], puntos[i][2] - puntos[i - 1][2]);
    seg.push(d);
    total += d;
  }
  let resto = Math.min(1, Math.max(0, f)) * total;
  for (let i = 0; i < seg.length; i++) {
    if (resto <= seg[i] || i === seg.length - 1) {
      const k = seg[i] ? Math.min(1, resto / seg[i]) : 0;
      const [p, q] = [puntos[i], puntos[i + 1]];
      return out.set(p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k, p[2] + (q[2] - p[2]) * k);
    }
    resto -= seg[i];
  }
  return out.set(...puntos[puntos.length - 1]);
}

type EstadoInst = Estado | "sin_datos_recientes" | "no_instalado";
const colorInst = (e: EstadoInst) =>
  e === "no_instalado" ? "#c3c9d0" : e === "sin_datos_recientes" ? C.idle : stateColor(e);

const PULSO_CABLE_S = 0.9; // sensor → Arduino
const FIRMA_S = 0.45; // el Debian firma el mensaje (HMAC-SHA256)
const PULSO_NUBE_S = 0.9; // Arduino → antena → nube

// Colores de la instalación (mismos que el plano de docs/img/instalacion-9800.png).
const COL = { dato: "#7fe8ff", canH: "#f08a4a", canL: "#3cc2b9", energia: "#e5484d", firma: "#f5c542" };

/**
 * Pulsos de datos: con cada lectura nueva (cambia `seq`), un punto de luz recorre cada cable desde su sensor
 * hasta el Arduino; después sale por la antena hacia la nube (MQTTS + firma HMAC).
 */
function Pulsos({ rutas, arduino, antena, seq }: { rutas: V3[][]; arduino: V3; antena: V3; seq?: number }) {
  const inicio = useRef<number | null>(null);
  const puntos = useRef<(Mesh | null)[]>([]);
  const ondas = useRef<(Mesh | null)[]>([]);
  const firma = useRef<Mesh>(null);
  const nube = useRef<Mesh>(null);
  const anillo = useRef<Mesh>(null);
  const clock = useThree((s) => s.clock);
  const tmp = useMemo(() => new Vector3(), []);
  const subida = useMemo<V3[]>(() => [arduino, [antena[0], antena[1] - 0.1, antena[2]], [antena[0], antena[1] + 3.2, antena[2]]], [arduino, antena]);

  useEffect(() => {
    if (seq != null) inicio.current = clock.getElapsedTime();
  }, [seq, clock]);

  useFrame(() => {
    const t0 = inicio.current;
    const t = t0 == null ? Infinity : clock.getElapsedTime() - t0;
    rutas.forEach((r, i) => {
      const m = puntos.current[i];
      if (m) {
        m.visible = t < PULSO_CABLE_S;
        if (m.visible) enRuta(r, t / PULSO_CABLE_S, m.position);
      }
      // Onda en el sensor al medir.
      const o = ondas.current[i];
      if (o) {
        const k = t / 0.5;
        o.visible = k < 1;
        if (o.visible) {
          o.position.set(...r[0]);
          o.scale.setScalar(0.4 + k * 1.6);
          (o.material as MeshBasicMaterial).opacity = 0.7 * (1 - k);
        }
      }
    });
    // Firma HMAC: anillo dorado que gira alrededor del Arduino antes de enviar.
    const f = firma.current;
    if (f) {
      const k = (t - PULSO_CABLE_S) / FIRMA_S;
      f.visible = k >= 0 && k < 1;
      if (f.visible) {
        f.position.set(arduino[0], arduino[1] + 0.08, arduino[2]);
        f.rotation.set(Math.PI / 2, 0, k * Math.PI * 2);
        f.scale.setScalar(0.8 + 0.4 * Math.sin(k * Math.PI));
        (f.material as MeshBasicMaterial).opacity = Math.sin(k * Math.PI);
      }
    }
    const n = nube.current;
    const a = anillo.current;
    const fase = (t - PULSO_CABLE_S - FIRMA_S) / PULSO_NUBE_S;
    if (n) {
      n.visible = fase >= 0 && fase < 1;
      if (n.visible) enRuta(subida, fase, n.position);
    }
    if (a) {
      // Anillo que se expande sobre la antena al transmitir.
      a.visible = fase >= 0.25 && fase < 1.2;
      if (a.visible) {
        const k = (fase - 0.25) / 0.95;
        a.scale.setScalar(0.2 + k * 2.2);
        (a.material as MeshBasicMaterial).opacity = 0.55 * (1 - k);
        tmp.set(antena[0], antena[1] + 0.2, antena[2]);
        a.position.copy(tmp);
      }
    }
  });

  return (
    <>
      {rutas.map((_, i) => (
        <mesh key={i} ref={(m) => (puntos.current[i] = m)} visible={false}>
          <sphereGeometry args={[0.055, 14, 10]} />
          <meshBasicMaterial color={COL.dato} toneMapped={false} />
        </mesh>
      ))}
      {rutas.map((_, i) => (
        <mesh key={`o${i}`} ref={(m) => (ondas.current[i] = m)} visible={false}>
          <sphereGeometry args={[0.12, 16, 12]} />
          <meshBasicMaterial color={COL.dato} transparent depthWrite={false} toneMapped={false} />
        </mesh>
      ))}
      <mesh ref={firma} visible={false}>
        <torusGeometry args={[0.32, 0.016, 8, 48, Math.PI * 1.6]} />
        <meshBasicMaterial color={COL.firma} transparent toneMapped={false} />
      </mesh>
      <mesh ref={nube} visible={false}>
        <sphereGeometry args={[0.08, 16, 12]} />
        <meshBasicMaterial color="#7fe8ff" toneMapped={false} />
      </mesh>
      <mesh ref={anillo} visible={false} rotation={[-Math.PI / 2, 0, 0]}>
        <torusGeometry args={[0.35, 0.012, 8, 48]} />
        <meshBasicMaterial color="#7fe8ff" transparent toneMapped={false} />
      </mesh>
    </>
  );
}

/** Placa Arduino UNO Q en su gabinete, con LED de actividad que destella con cada lectura. */
function Arduino({ p, seq, activo }: { p: V3; seq?: number; activo: boolean }) {
  const led = useRef<MeshStandardMaterial>(null);
  const clock = useThree((s) => s.clock);
  const ultima = useRef(-10);
  useEffect(() => {
    if (seq != null) ultima.current = clock.getElapsedTime();
  }, [seq, clock]);
  useFrame(() => {
    if (!led.current) return;
    const dt = clock.getElapsedTime() - ultima.current;
    // Latido tenue si está en línea; destello al enviar.
    const latido = activo ? 0.35 + 0.25 * Math.sin(clock.getElapsedTime() * 3) : 0.05;
    led.current.emissiveIntensity = dt < 0.25 ? 3 : latido;
  });
  return (
    <group position={p}>
      {/* Gabinete con tapa translúcida */}
      <B p={[0, 0, 0]} s={[0.46, 0.04, 0.34]} color="#2a2f36" />
      <B p={[0, 0.09, 0]} s={[0.46, 0.14, 0.34]} color="#9fb3c0" opacity={0.25} rough={0.1} />
      {/* Placa (UNO Q: azul petróleo), procesador, pines y puertos */}
      <B p={[0, 0.035, 0]} s={[0.34, 0.012, 0.24]} color="#0b6b7d" rough={0.5} />
      <B p={[0.02, 0.05, 0.02]} s={[0.08, 0.02, 0.08]} color="#16181b" />
      <B p={[-0.13, 0.048, 0]} s={[0.04, 0.025, 0.12]} color="#c0c6cc" metal={0.6} />
      {[-0.08, 0.08].map((x) => (
        <B key={x} p={[x, 0.05, -0.105]} s={[0.12, 0.02, 0.012]} color="#16181b" />
      ))}
      <mesh position={[0.13, 0.05, 0.09]}>
        <sphereGeometry args={[0.014, 10, 8]} />
        <meshStandardMaterial ref={led} color="#1aff8c" emissive="#1aff8c" emissiveIntensity={0.4} toneMapped={false} />
      </mesh>
    </group>
  );
}

/** Antena 4G/LTE en el techo, sobre el gabinete. */
function Antena({ p }: { p: V3 }) {
  return (
    <group position={p}>
      <B p={[0, 0.02, 0]} s={[0.16, 0.04, 0.16]} color="#2a2f36" />
      <mesh position={[0, 0.2, 0]}>
        <cylinderGeometry args={[0.012, 0.02, 0.32, 10]} />
        <meshStandardMaterial color="#16181b" />
      </mesh>
    </group>
  );
}

/** Puntos que avanzan sin parar por una ruta (flujo continuo, en un solo sentido). */
function Flujo({ ruta, color, n = 5, periodo = 1.6, size = 0.04 }: { ruta: V3[]; color: string; n?: number; periodo?: number; size?: number }) {
  const refs = useRef<(Mesh | null)[]>([]);
  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    refs.current.forEach((m, i) => {
      if (m) enRuta(ruta, (t / periodo + i / n) % 1, m.position);
    });
  });
  return (
    <>
      {Array.from({ length: n }, (_, i) => (
        <mesh key={i} ref={(m) => (refs.current[i] = m)}>
          <sphereGeometry args={[size, 10, 8]} />
          <meshBasicMaterial color={color} toneMapped={false} />
        </mesh>
      ))}
    </>
  );
}

/** Ruta por la charola del techo (como los cables de sensores); `dz` separa cables paralelos. */
function rutaCharola(g: Geo, desde: V3, hasta: V3, dz = 0): V3[] {
  const bandeja = (g.dd ? g.Y.deck : g.ceiling) - 0.1 - Math.abs(dz) * 0.5;
  const zB = -1.19 + dz;
  return [desde, [desde[0], bandeja, desde[2]], [desde[0], bandeja, zB], [hasta[0], bandeja, zB], [hasta[0], hasta[1] + 0.04, hasta[2]]];
}

/** Equipo con zona para pasar el cursor (las etiquetas compactas solo aparecen al pasar por encima). */
function Equipo({ id, p, onHover, children }: { id: string; p: V3; onHover: (id: string | undefined) => void; children: ReactNode }) {
  return (
    <group
      position={p}
      onPointerOver={(e) => {
        e.stopPropagation();
        onHover(id);
      }}
      onPointerOut={() => onHover(undefined)}
    >
      {children}
    </group>
  );
}

/** Conector del FMS Gateway bajo el tablero, con LED que late mientras llegan tramas. */
function ConectorFms({ activo }: { activo: boolean }) {
  const led = useRef<MeshStandardMaterial>(null);
  useFrame(({ clock }) => {
    if (led.current) led.current.emissiveIntensity = activo ? 1.2 + Math.sin(clock.getElapsedTime() * 18) : 0.05;
  });
  return (
    <>
      <B p={[0, 0, 0]} s={[0.28, 0.16, 0.12]} color="#1f3a5f" />
      <B p={[0, 0, 0.065]} s={[0.17, 0.08, 0.02]} color="#0f1a2b" />
      <mesh position={[0.1, 0.05, 0.065]}>
        <sphereGeometry args={[0.014, 10, 8]} />
        <meshStandardMaterial ref={led} color={COL.canH} emissive={COL.canH} emissiveIntensity={0.4} toneMapped={false} />
      </mesh>
    </>
  );
}

function ChipInst({
  position,
  estado,
  titulo,
  valor,
  detalle,
}: {
  position: V3;
  estado: EstadoInst;
  titulo: string;
  valor?: string;
  detalle?: ReactNode;
}) {
  return (
    <Html position={position} center zIndexRange={[25, 0]} style={{ pointerEvents: "none" }}>
      <div
        className={`whitespace-nowrap rounded-lg border border-line bg-surface/95 px-2 py-1 text-[11px] font-medium text-ink shadow-sm ${
          estado === "no_instalado" ? "opacity-80" : ""
        }`}
      >
        <span className="flex items-center gap-1.5">
          <span
            className={`size-2 rounded-full ${estado === "sin_datos_recientes" ? "animate-pulse" : ""}`}
            style={{ background: colorInst(estado) }}
          />
          {titulo}
          {valor && <span className="tabular text-muted">· {valor}</span>}
        </span>
        {detalle && <span className="mt-0.5 block font-normal text-muted">{detalle}</span>}
      </div>
    </Html>
  );
}

function valorPunto(pt: PuntoSensor, s?: Sensores): string | undefined {
  if (!s) return undefined;
  const partes = pt.keys
    .filter((k) => tieneSensor(s, k))
    .map((k) => {
      const m = sensorMeta(k);
      return `${formatValor(k, s)}${m.unit ? ` ${m.unit}` : ""}`;
    });
  return partes.length ? partes.join(" · ") : undefined;
}

/** Vista "Instalación": Arduino UNO Q, sensores en su punto de montaje, cableado y pulsos de datos. */
function Instalacion({
  sensores,
  vehiculo,
  lectura,
  stale,
  reducedMotion,
  etiquetas,
}: {
  sensores?: Sensores;
  vehiculo?: Vehiculo;
  lectura?: { seq: number; recibida: string };
  stale: boolean;
  reducedMotion: boolean;
  /** "completas" (pantalla completa): una etiqueta por sensor. "compactas": solo al pasar el cursor. */
  etiquetas: "completas" | "compactas";
}) {
  const completas = etiquetas === "completas";
  const g = useGeo();
  const [hover, setHover] = useState<string>();
  const puntos = useMemo(() => puntosSensores(g), [g]);
  const ard = posArduino(g);
  const antena: V3 = [ard[0], g.Y.top + 0.02, ard[2]];
  const enLinea = !!lectura && !stale;

  const datos = puntos.map((pt) => {
    const instalado = pt.keys.some((k) => tieneSensor(sensores, k));
    const estado: EstadoInst = !instalado
      ? "no_instalado"
      : stale
        ? "sin_datos_recientes"
        : (estadoZona(pt.keys.map((k) => (sensores ? estadoSensor(k, sensores) : undefined))) ?? "sin_datos_recientes");
    return { pt, instalado, estado, ruta: rutaCable(g, ard, pt.p) };
  });
  const rutas = datos.filter((d) => d.instalado).map((d) => d.ruta);
  const n = rutas.length;

  // FMS Gateway (bajo el tablero) → par trenzado CAN → adaptador USB-CAN junto al Arduino (solo escucha).
  const fl = g.Y.floor;
  const fms: V3 = [g.driverX + 0.5, fl + 0.5, -0.95];
  const adaptador: V3 = [ard[0] + 0.38, ard[1] + 0.02, ard[2]];
  const canH = rutaCharola(g, fms, adaptador, 0);
  const canL = canH.map(([x, y, z]) => [x, y - 0.03, z + 0.03] as V3);
  const conFms = !!vehiculo && !stale;
  // Alimentación: 24 V con ignición (caja de fusibles del tablero) → convertidor 24→5 V junto al Arduino.
  const fuente: V3 = [g.driverX + 0.5, fl + 0.88, -1.0];
  const convertidor: V3 = [ard[0] - 0.38, ard[1] + 0.02, ard[2]];
  const energia = rutaCharola(g, fuente, convertidor, 0.1);
  const valorFms = vehiculo
    ? [
        vehiculo.velocidad_kmh !== undefined && `${Math.round(vehiculo.velocidad_kmh)} km/h`,
        vehiculo.motor_rpm !== undefined && `${Math.round(vehiculo.motor_rpm)} rpm`,
        vehiculo.puertas_abiertas !== undefined && (vehiculo.puertas_abiertas ? "puertas abiertas" : "puertas cerradas"),
      ].filter(Boolean).join(" · ")
    : "sin datos";

  return (
    <group>
      <Arduino p={ard} seq={lectura?.seq} activo={enLinea} />
      <Antena p={antena} />

      {/* FMS Gateway → CAN (dos hilos) → adaptador USB-CAN en listen-only */}
      <Equipo id="fms" p={fms} onHover={setHover}>
        <ConectorFms activo={conFms && !reducedMotion} />
      </Equipo>
      <Line points={canH} color={COL.canH} lineWidth={2} transparent opacity={conFms ? 0.95 : 0.4} />
      <Line points={canL} color={COL.canL} lineWidth={2} transparent opacity={conFms ? 0.95 : 0.4} />
      <Equipo id="usbcan" p={adaptador} onHover={setHover}>
        <B p={[0, 0, 0]} s={[0.17, 0.05, 0.08]} color="#22303f" />
        <B p={[-0.1, 0, 0]} s={[0.04, 0.03, 0.05]} color="#c0c6cc" metal={0.6} />
      </Equipo>
      <Line points={[adaptador, [ard[0] + 0.17, ard[1] + 0.05, ard[2]]]} color="#2a2f36" lineWidth={2} />
      {conFms && !reducedMotion && <Flujo ruta={canH} color={COL.canH} n={7} periodo={1.1} size={0.035} />}

      {/* Alimentación 24 V con ignición → fusible → convertidor a 5 V */}
      <Equipo id="energia" p={fuente} onHover={setHover}>
        <B p={[0, 0, 0]} s={[0.24, 0.14, 0.1]} color="#3b2a2a" />
        <B p={[0, 0.075, 0]} s={[0.2, 0.02, 0.08]} color={COL.energia} emissive={COL.energia} glow={0.4} />
      </Equipo>
      <Line points={energia} color={COL.energia} lineWidth={2} transparent opacity={0.85} />
      <Equipo id="dcdc" p={convertidor} onHover={setHover}>
        <B p={[0, 0, 0]} s={[0.15, 0.05, 0.1]} color="#5b6b7a" metal={0.3} />
      </Equipo>
      <Line points={[convertidor, [ard[0] - 0.17, ard[1] + 0.05, ard[2]]]} color={COL.energia} lineWidth={2} />
      {!reducedMotion && <Flujo ruta={energia} color={COL.energia} n={3} periodo={3.2} size={0.03} />}
      {/* Cable del Arduino a la antena (atraviesa el techo) */}
      <Line points={[[ard[0], ard[1] + 0.06, ard[2]], [antena[0], antena[1], antena[2]]]} color="#2a2f36" lineWidth={2} />

      {datos.map(({ pt, instalado, estado, ruta }) => (
        <group key={pt.id}>
          {instalado && <Line points={ruta} color={colorInst(estado)} lineWidth={2} transparent opacity={0.9} />}
          <mesh
            position={pt.p}
            onPointerOver={(e) => {
              e.stopPropagation();
              setHover(pt.id);
            }}
            onPointerOut={() => setHover((h) => (h === pt.id ? undefined : h))}
          >
            <boxGeometry args={completas ? [0.16, 0.09, 0.12] : [0.22, 0.13, 0.17]} />
            <meshStandardMaterial
              color={colorInst(estado)}
              emissive={colorInst(estado)}
              emissiveIntensity={instalado ? 0.55 : 0}
              transparent={!instalado}
              opacity={instalado ? 1 : 0.35}
              toneMapped={!instalado}
            />
          </mesh>
          {((completas && instalado) || hover === pt.id) && (
            <ChipInst
              position={[pt.p[0], pt.p[1] + 0.32, pt.p[2]]}
              estado={estado}
              titulo={pt.nombre}
              valor={instalado ? valorPunto(pt, sensores) : "no instalado"}
              detalle={
                hover === pt.id ? (
                  <>
                    {pt.hw}
                    <br />
                    {pt.montaje}
                    {estado === "sin_datos_recientes" && (
                      <>
                        <br />
                        <span className="text-warn">Sin lecturas recientes</span>
                      </>
                    )}
                  </>
                ) : undefined
              }
            />
          )}
        </group>
      ))}

      <ChipInst
        position={[ard[0], ard[1] + 0.55, ard[2] + 0.1]}
        estado={enLinea ? "normal" : "sin_datos_recientes"}
        titulo="Arduino UNO Q"
        valor={completas ? (lectura ? `lectura #${lectura.seq}` : "sin lecturas") : `${n} sensores`}
        detalle={completas ? `${n} ${n === 1 ? "sensor activo" : "sensores activos"}${conFms ? " + FMS" : ""} · firma HMAC + mTLS` : undefined}
      />
      {(completas || hover === "fms") && (
        <ChipInst
          position={[fms[0], fms[1] + 0.42, fms[2] + 0.2]}
          estado={conFms ? "normal" : vehiculo ? "sin_datos_recientes" : "no_instalado"}
          titulo="FMS Gateway (CAN)"
          valor={valorFms}
          detalle={hover === "fms" ? <>Salida CAN oficial de Volvo<br />Solo escucha: el Arduino no puede transmitir</> : undefined}
        />
      )}
      {(completas || hover === "usbcan") && (
        <ChipInst
          position={[adaptador[0] + 0.25, adaptador[1] - 0.32, adaptador[2] + 0.2]}
          estado={conFms ? "normal" : "sin_datos_recientes"}
          titulo="USB-CAN"
          valor="listen-only"
          detalle={hover === "usbcan" ? <>TX sin conectar · transceptor en silencio</> : undefined}
        />
      )}
      {hover === "energia" && (
        <ChipInst position={[fuente[0], fuente[1] + 0.32, fuente[2]]} estado="normal" titulo="24 V con ignición" valor="fusible 2 A"
          detalle="Se apaga con la llave: no descarga la batería" />
      )}
      {hover === "dcdc" && (
        <ChipInst position={[convertidor[0], convertidor[1] + 0.32, convertidor[2]]} estado="normal" titulo="Convertidor" valor="24 V → 5 V"
          detalle="Automotriz: aguanta el arranque del motor" />
      )}
      {completas && (
        <ChipInst
          position={[antena[0], antena[1] + 0.75, antena[2]]}
          estado={enLinea ? "normal" : "sin_datos_recientes"}
          titulo="4G → servidor"
          valor="MQTTS 8883"
        />
      )}
      {!reducedMotion && <Pulsos rutas={rutas} arduino={ard} antena={antena} seq={lectura?.seq} />}
    </group>
  );
}

// ---------------------------------------------------------------- Etiquetas y cámara
function Tag({ position, estado, children }: { position: V3; estado: Estado | undefined; children: ReactNode }) {
  // En pantallas angostas las etiquetas se enciman y repiten lo que ya dicen las tarjetas de sensores debajo
  // del gemelo: se ocultan (el modelo sigue mostrando el estado con sus colores).
  return (
    <Html position={position} center zIndexRange={[20, 0]} style={{ pointerEvents: "none" }}>
      <div className="glass flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium text-ink max-sm:hidden">
        <span className="size-2 rounded-full ring-2 ring-white" style={{ background: stateColor(estado) }} />
        {children}
        {estado === "atencion" && <span className="text-warn">· Atención</span>}
      </div>
    </Html>
  );
}

/** Lleva la cámara suavemente a la vista elegida (o de golpe con "reducir movimiento"). */
function CameraRig({
  view,
  reducedMotion,
  apiRef,
  distancia = 1,
}: {
  view: TwinView;
  reducedMotion: boolean;
  apiRef?: MutableRefObject<TwinApi | null>;
  distancia?: number;
}) {
  const g = useGeo();
  // Los encuadres están pensados para un lienzo ancho (≈ 1.7:1, escritorio). En uno más angosto (teléfono) el
  // autobús se cortaba: se aleja la cámara en proporción. Redondeado para no reencuadrar con cada píxel.
  const aspecto = useThree((s) => s.size.width / Math.max(1, s.size.height));
  const porAspecto = Math.round(Math.min(1.9, Math.max(1, 1.7 / aspecto)) * 20) / 20;
  const factor = distancia * porAspecto;
  // `distancia` > 1 aleja la cámara desde el punto observado (p. ej. vistas previas más angostas).
  const presets = useMemo(() => {
    const base = camaras(g);
    if (factor === 1) return base;
    const lejos = (c: { pos: Vector3; look: Vector3 }) => {
      const offset = c.pos.clone().sub(c.look);
      return { look: c.look, pos: offset.setLength(Math.min(MAX_DIST, offset.length() * factor)).add(c.look) };
    };
    return { exterior: lejos(base.exterior), interior: lejos(base.interior), instalacion: lejos(base.instalacion) };
  }, [g, factor]);
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as unknown as { target: Vector3; update: () => void } | null;
  const goal = useRef<{ pos: Vector3; look: Vector3 } | null>(null);
  const goalDesde = useRef(0);
  const clock = useThree((s) => s.clock);

  // Si el usuario toma el control (arrastrar, rueda, pellizco), se cancela cualquier viaje automático de la
  // cámara: si no, el viaje seguiría jalando la cámara de regreso a su encuadre.
  useEffect(() => {
    const c = controls as unknown as {
      addEventListener?: (t: string, f: () => void) => void;
      removeEventListener?: (t: string, f: () => void) => void;
    } | null;
    const soltar = () => {
      goal.current = null;
    };
    c?.addEventListener?.("start", soltar);
    return () => c?.removeEventListener?.("start", soltar);
  }, [controls]);

  // Al cambiar de vista o de autobús (otro largo/altura), reencuadrar.
  useEffect(() => {
    const preset = presets[view];
    if (reducedMotion && controls) {
      camera.position.copy(preset.pos);
      controls.target.copy(preset.look);
      controls.update();
      goal.current = null;
    } else {
      goal.current = preset;
      goalDesde.current = clock.getElapsedTime();
    }
  }, [view, reducedMotion, camera, controls, presets, clock]);

  useEffect(() => {
    if (!apiRef) return;
    apiRef.current = {
      zoom: (factor) => {
        if (!controls) return;
        goal.current = null;
        const offset = camera.position.clone().sub(controls.target);
        const dist = Math.min(MAX_DIST, Math.max(MIN_DIST, offset.length() * factor));
        camera.position.copy(controls.target).add(offset.setLength(dist));
        controls.update();
      },
      reset: () => {
        const preset = presets[view];
        if (reducedMotion && controls) {
          camera.position.copy(preset.pos);
          controls.target.copy(preset.look);
          controls.update();
        } else {
          goal.current = preset;
          goalDesde.current = clock.getElapsedTime();
        }
      },
    };
    return () => {
      apiRef.current = null;
    };
  }, [apiRef, view, reducedMotion, camera, controls, presets, clock]);

  useFrame((_, dt) => {
    const goalNow = goal.current;
    if (!goalNow || !controls) return;
    const k = 1 - Math.exp(-dt * 4);
    camera.position.lerp(goalNow.pos, k);
    controls.target.lerp(goalNow.look, k);
    controls.update();
    // Llegó (o ya pasó suficiente tiempo: con el giro automático la cámara se mueve y nunca "llega" exacto).
    if (camera.position.distanceTo(goalNow.pos) < 0.05 || clock.getElapsedTime() - goalDesde.current > 2.5) {
      goal.current = null;
    }
  });
  return null;
}

/** Contenido de la escena (dentro de los contextos de modelo y librea). */
function Escena({
  sensores,
  vehiculo,
  estados,
  view,
  lectura,
  stale,
  reducedMotion,
  etiquetas,
}: {
  sensores?: Sensores;
  vehiculo?: Vehiculo;
  estados: { ac?: Estado; wc?: Estado; luz?: Estado };
  view: TwinView;
  lectura?: { seq: number; recibida: string };
  stale: boolean;
  reducedMotion: boolean;
  etiquetas: "completas" | "compactas";
}) {
  const g = useGeo();
  const l = useLibrea();
  const interior = view !== "exterior"; // interior e instalación: sin techo ni costado derecho
  const instalacion = view === "instalacion";
  const abierta = sensores?.wc_puerta_abierta ?? false;
  const { top } = g.Y;
  const wcX = (g.cabin.x0 + g.cabin.x1) / 2;
  const cabinaY = g.dd ? g.Y.deck + 1.6 : 2.3;
  return (
    <>
      <Side z={-HALF_W} doors={[]} cut={false} />
      <Side z={HALF_W} doors={g.doors} cut={interior} />
      <Front />
      <Rear />
      {!interior && <Roof ac={estados.ac} />}
      {!interior && sensores?.salida_emergencia_abierta != null && <EmergencyHatch abierta={sensores.salida_emergencia_abierta} />}
      <Wheels />
      {l.escudo === "gatos-negros" && (
        <Suspense fallback={null}>
          <Logos />
        </Suspense>
      )}
      <Wordmarks />
      <ArteCostado cortado={interior} />
      <Interior sensores={sensores} estados={estados} view={view} />
      {instalacion && (
        <Instalacion sensores={sensores} vehiculo={vehiculo} lectura={lectura} stale={stale} reducedMotion={reducedMotion} etiquetas={etiquetas} />
      )}

      {/* Una etiqueta por zona, solo si la unidad tiene ese sensor instalado (en "instalación" las da cada sensor) */}
      {!instalacion && sensores?.ac_temp_c != null && (
        <Tag position={interior ? [0, top + 0.4, -0.98] : [0.6, top + 1.0, 0]} estado={estados.ac}>
          A/C {sensores.ac_temp_c.toFixed(1)} °C
        </Tag>
      )}
      {!instalacion && sensores && (sensores.wc_nivel_pct != null || sensores.wc_puerta_abierta != null || sensores.wc_agua_pct != null) && (
        <Tag position={interior ? [wcX, g.Y.floor + 2.25, -0.6] : [wcX, top + 0.6, -0.6]} estado={estados.wc}>
          Sanitario
          {sensores.wc_nivel_pct != null && ` ${Math.round(sensores.wc_nivel_pct)} %`}
          {sensores.wc_puerta_abierta != null && ` · ${abierta ? "abierta" : "cerrada"}`}
          {sensores.wc_agua_pct != null && ` · agua ${Math.round(sensores.wc_agua_pct)} %`}
        </Tag>
      )}
      {!instalacion && sensores && (sensores.cabina_temp_c != null || sensores.cabina_humedad_pct != null || sensores.cabina_co2_ppm != null) && (
        <Tag
          position={interior ? [-1.5, cabinaY, 0.2] : [-1.5, top + 0.6, 0]}
          estado={estadoZona([
            estadoSensor("cabina_temp_c", sensores),
            estadoSensor("cabina_humedad_pct", sensores),
            estadoSensor("cabina_co2_ppm", sensores),
          ])}
        >
          Cabina
          {sensores.cabina_temp_c != null && ` ${formatValor("cabina_temp_c", sensores)} °C`}
          {sensores.cabina_humedad_pct != null && ` · ${formatValor("cabina_humedad_pct", sensores)} %`}
          {sensores.cabina_co2_ppm != null && ` · ${formatValor("cabina_co2_ppm", sensores)} ppm`}
        </Tag>
      )}
      {!instalacion && sensores?.extintor_presion_ok != null && (
        <Tag
          position={interior ? [g.driverX - 0.25, 1.9, -1.0] : [g.driverX, 2.4, -1.7]}
          estado={estadoSensor("extintor_presion_ok", sensores)}
        >
          Extintor · {formatValor("extintor_presion_ok", sensores).toLowerCase()}
        </Tag>
      )}
      {!instalacion && sensores?.salida_emergencia_abierta != null && (
        <Tag position={[-2.75, interior ? top + 0.3 : top + 0.95, 0.45]} estado={estadoSensor("salida_emergencia_abierta", sensores)}>
          Salida emergencia · {formatValor("salida_emergencia_abierta", sensores).toLowerCase()}
        </Tag>
      )}
      {!instalacion && sensores?.luz_interior_lux != null && (
        <Tag position={interior ? [2.8, top + 0.4, 0.45] : [g.halfL - 2.4, top + 0.6, 0]} estado={estados.luz}>
          Luz {Math.round(sensores.luz_interior_lux)} lx
        </Tag>
      )}

      <ContactShadows position={[0, 0.002, 0]} scale={g.halfL * 2 + 10} blur={2.2} opacity={0.5} far={g.Y.top + 0.5} resolution={512} color="#0b1b3f" />
    </>
  );
}

// ---------------------------------------------------------------- Estudio (luz, piso y efectos)
/** Color del estudio: fondo, niebla y desvanecido del piso (mismo tono que el contenedor HTML). */
const ESTUDIO = "#e9eff8";

/**
 * Entorno de luz procedural: "softboxes" (Lightformer) renderizados una sola vez a un cubemap. Da reflejos
 * reales a la pintura metalizada y al vidrio sin descargar un HDRI (el CSP solo permite recursos propios).
 */
function Iluminacion() {
  return (
    <Environment resolution={256} frames={1} environmentIntensity={0.85}>
      {/* Techo de estudio: tres paneles largos que corren a lo largo del autobús */}
      {[-4, 0, 4].map((z) => (
        <Lightformer key={z} form="rect" intensity={2.2} position={[0, 9, z]} rotation-x={Math.PI / 2} scale={[24, 1.6, 1]} />
      ))}
      {/* Laterales: líneas de brillo sobre los costados */}
      <Lightformer form="rect" intensity={1.4} position={[0, 2.5, 12]} scale={[30, 2.2, 1]} />
      <Lightformer form="rect" intensity={0.9} position={[0, 2.5, -12]} rotation-y={Math.PI} scale={[30, 2.2, 1]} />
      {/* Contraluz frío de marca (azul cielo) y relleno cálido al frente */}
      <Lightformer form="ring" color="#7cc8ff" intensity={2.5} position={[-14, 4, -6]} scale={5} onUpdate={(o) => o.lookAt(0, 0, 0)} />
      <Lightformer form="circle" color="#fff3df" intensity={1.6} position={[14, 5, 4]} scale={4} onUpdate={(o) => o.lookAt(0, 0, 0)} />
    </Environment>
  );
}

/** Piso del estudio: retícula técnica que se desvanece en la niebla (lectura de "gemelo digital"). */
function Piso() {
  return (
    <Grid
      position={[0, -0.005, 0]}
      infiniteGrid
      cellSize={0.5}
      cellThickness={0.6}
      cellColor="#c9d5e6"
      sectionSize={2.5}
      sectionThickness={1}
      sectionColor="#a9bad3"
      fadeDistance={42}
      fadeStrength={1.6}
      followCamera={false}
    />
  );
}

/**
 * Posproceso: un bloom leve que solo toca lo que de verdad brilla (LED del Arduino, pulsos, faros), el mismo
 * tono ACES del renderizador (el compositor lo omite) y SMAA. Se apaga si el equipo no da el ancho.
 * Sin oclusión ambiental (N8AO): lavaba los colores y dejaba artefactos en el horizonte de la retícula.
 */
function Efectos() {
  return (
    <EffectComposer multisampling={0} enableNormalPass={false}>
      <Bloom mipmapBlur luminanceThreshold={0.95} luminanceSmoothing={0.2} intensity={0.45} />
      <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
      <SMAA />
    </EffectComposer>
  );
}

// ---------------------------------------------------------------- Componente
export function BusTwin3D({
  sensores,
  vehiculo,
  estados,
  view,
  rotate,
  reducedMotion,
  modelo = MODELOS["9800-4x2"],
  librea = LIBREAS.generica,
  wheelZoom = false,
  apiRef,
  className = "h-80 w-full",
  distancia = 1,
  lectura,
  stale = false,
  calidad = "basica",
}: {
  sensores?: Sensores;
  /** Datos del FMS Gateway (vista "instalación"). */
  vehiculo?: Vehiculo;
  estados: { ac?: Estado; wc?: Estado; luz?: Estado };
  view: TwinView;
  rotate: boolean;
  reducedMotion: boolean;
  modelo?: Modelo;
  librea?: Librea;
  /** Zoom con rueda/pellizco. Solo en pantalla completa, para no atrapar el scroll de la página. */
  wheelZoom?: boolean;
  apiRef?: MutableRefObject<TwinApi | null>;
  className?: string;
  /** Última lectura recibida: cada `seq` nuevo dispara los pulsos de la vista "instalación". */
  lectura?: { seq: number; recibida: string };
  /** Sin lecturas recientes. */
  stale?: boolean;
  /** Factor de alejamiento de la cámara (1 = encuadre normal). */
  distancia?: number;
  /**
   * "estudio": fondo, piso con retícula, niebla y posproceso (gemelo principal).
   * "basica": solo la luz de entorno, fondo transparente (vistas previas, p. ej. el editor de estilos).
   */
  calidad?: "estudio" | "basica";
}) {
  const geo = useMemo(() => makeGeo(modelo), [modelo]);
  // El posproceso se retira si el equipo no sostiene la tasa de cuadros (PerformanceMonitor).
  const [efectos, setEfectos] = useState(true);
  const [listo, setListo] = useState(false);
  const estudio = calidad === "estudio";
  // En cuanto el usuario arrastra el modelo, el giro automático se detiene y la cámara se queda donde la dejó.
  const [tocado, setTocado] = useState(false);
  const interior = view !== "exterior";
  const abierta = sensores?.wc_puerta_abierta ?? false;
  // WebGL no es legible por lectores de pantalla: el contenedor describe el mismo estado en texto.
  const descripcion =
    `Modelo 3D del autobús ${modelo.nombre} ${modelo.traccion} de ${modelo.pisos === 2 ? "dos pisos" : "un piso"}, ` +
    `vista ${view}. Aire acondicionado: ${stateText(estados.ac)}. ` +
    (tieneSensor(sensores, "wc_puerta_abierta") || tieneSensor(sensores, "wc_nivel_pct")
      ? `Sanitario: ${stateText(estados.wc)}, puerta ${abierta ? "abierta" : "cerrada"}. `
      : "") +
    `Iluminación interior: ${stateText(estados.luz)}.` +
    (view === "instalacion"
      ? ` Instalación: Arduino UNO Q con ${
          sensores ? Object.keys(sensores).length : 0
        } sensores activos${vehiculo ? " y datos del FMS Gateway por CAN en solo escucha" : ""}${stale ? ", sin lecturas recientes" : ""}.`
      : "");

  return (
    <div className={`relative ${className}`} role="img" aria-label={descripcion}>
      {/* Mientras se compila la escena: un velo con brillo (sin saltos de diseño, el lienzo ya ocupa su sitio). */}
      {!listo && <div aria-hidden className="shimmer pointer-events-none absolute inset-0 z-10" />}
      <Canvas
        camera={{
          position: (() => {
            const c = camaras(geo).exterior;
            return c.pos.clone().sub(c.look).multiplyScalar(distancia).add(c.look).toArray();
          })(),
          fov: 35,
        }}
        dpr={[1, 2]}
        gl={{ antialias: !estudio, powerPreference: "high-performance" }}
        onCreated={() => requestAnimationFrame(() => setListo(true))}
        className={`transition-opacity duration-500 ${listo ? "opacity-100" : "opacity-0"}`}
      >
        {estudio && <color attach="background" args={[ESTUDIO]} />}
        {estudio && <fog attach="fog" args={[ESTUDIO, 26, 58]} />}
        <hemisphereLight args={["#ffffff", "#b9c0c8", estudio ? 0.55 : 0.8]} />
        <directionalLight position={[8, 12, 6]} intensity={estudio ? 1.1 : 1.2} />
        <directionalLight position={[-6, 6, -8]} intensity={0.35} />
        <Suspense fallback={null}>
          <Iluminacion />
        </Suspense>
        {estudio && <Piso />}
        <AdaptiveDpr pixelated={false} />
        {estudio && <PerformanceMonitor onDecline={() => setEfectos(false)} flipflops={2} onFallback={() => setEfectos(false)} />}
        {estudio && efectos && <Efectos />}

        <GeoCtx.Provider value={geo}>
          <LibreaCtx.Provider value={librea}>
            <Escena
              sensores={sensores}
              vehiculo={vehiculo}
              estados={estados}
              view={view}
              lectura={lectura}
              stale={stale}
              reducedMotion={reducedMotion}
              etiquetas={wheelZoom ? "completas" : "compactas"}
            />
            <CameraRig view={view} reducedMotion={reducedMotion} apiRef={apiRef} distancia={distancia} />
          </LibreaCtx.Provider>
        </GeoCtx.Provider>

        <OrbitControls
          makeDefault
          enablePan={false}
          enableZoom={wheelZoom}
          minDistance={MIN_DIST}
          maxDistance={MAX_DIST}
          maxPolarAngle={Math.PI / 2.05}
          autoRotate={rotate && !reducedMotion && !interior && !tocado}
          autoRotateSpeed={0.5}
          onStart={() => setTocado(true)}
        />
      </Canvas>
    </div>
  );
}
