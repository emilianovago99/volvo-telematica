import { ContactShadows, Html, OrbitControls, RoundedBox, useTexture } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Suspense, useEffect, useMemo, useRef, type MutableRefObject, type ReactNode } from "react";
import { CanvasTexture, SRGBColorSpace, Vector3 } from "three";
import logoUrl from "../assets/gatos-negros.jpg";
import { THRESHOLDS, estadoSensor, estadoZona, formatValor, tieneSensor, type Estado } from "../lib/sensors";
import type { Sensores } from "../types/telemetry";

/**
 * Gemelo digital del autobús urbano (12 m), modelado de forma procedural (sin modelos externos:
 * el CSP solo permite recursos propios).
 *  - Vista exterior: carrocería completa con ventanas, puertas, ruedas, faros, equipo de A/C en techo
 *    rotulación VOLVO (frente, costados y trasera) y el escudo de los Gatos Negros (costados y trasera).
 *  - Vista interior: se retiran techo y costado derecho para ver asientos, pasamanos, cabina del
 *    sanitario (puerta y nivel del tanque), ductos de A/C y luminarias, que reaccionan a los sensores.
 * Ejes: +x = frente, +y = arriba, +z = costado derecho (puertas). Unidades en metros.
 */

export type TwinView = "exterior" | "interior";
/** Controles imperativos de la cámara, para los botones fuera del lienzo. */
export interface TwinApi {
  zoom: (factor: number) => void; // < 1 acerca, > 1 aleja
  reset: () => void; // vuelve al encuadre de la vista actual
}
const MIN_DIST = 5;
const MAX_DIST = 28;
type V3 = [number, number, number];
type Range = [number, number];

// ---------------------------------------------------------------- Dimensiones
const HALF_L = 6;
const W = 2.5;
const HALF_W = W / 2;
const Y = { skirt: 0.32, belt: 1.0, win0: 1.25, win1: 2.6, top: 3.0, floor: 0.75 };
const WHEELS_X = [3.9, -3.4];
const WHEEL_GAPS: Range[] = WHEELS_X.map((x) => [x - 0.62, x + 0.62]);
const DOORS: Range[] = [
  [4.35, 5.35], // delantera
  [-0.25, 0.85], // central
];
const PILLARS_X = [-5.3, -3.8, -2.3, -0.8, 1.6, 3.1, 4.0];

// ---------------------------------------------------------------- Materiales (colores)
// Librea dorado champaña con detalles negros (referencia: autobús del equipo).
const C = {
  body: "#c9b27c", // pintura dorada
  skirt: "#b59c66", // faldón, un tono más oscuro
  stripe: "#15171a", // franja negra (como la rotulación)
  trim: "#16181b", // pilares, marcos, defensas
  glass: "#0f161b", // vidrio polarizado oscuro
  chassis: "#2e333a",
  level: "#0b6b7d", // = --color-accent (indicador de nivel)
  tire: "#1d2126",
  rim: "#e3e6ea", // rin cromado
  floor: "#4a5058",
  seat: "#35505c",
  pole: "#d9a400",
  wcWall: "#e7ebee",
  ok: "#1a6b40", // = --color-ok
  warn: "#c2560f", // naranja (≠ dorado de la carrocería), ≥ 3:1 sobre el fondo del panel
  idle: "#aab1ba",
};

/** Pintura metalizada de la carrocería. */
const PAINT = { color: C.body, rough: 0.35, metal: 0.25 } as const;
const PAINT_LOW = { color: C.skirt, rough: 0.4, metal: 0.25 } as const;

const stateColor = (e: Estado | undefined) => (e === undefined ? C.idle : e === "atencion" ? C.warn : C.ok);
const stateText = (e: Estado | undefined) =>
  e === undefined ? "sin datos" : e === "atencion" ? "requiere atención" : "normal";

const CAMERA: Record<TwinView, { pos: Vector3; look: Vector3 }> = {
  exterior: { pos: new Vector3(11, 5.2, 11), look: new Vector3(0, 1.5, 0) },
  interior: { pos: new Vector3(3, 10.5, 9), look: new Vector3(-0.3, 1.1, 0) },
};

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

const Glass = (props: { x: Range; y: Range; z: number }) => (
  <Panel {...props} d={0.04} color={C.glass} rough={0.08} metal={0.4} opacity={0.62} />
);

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
function Side({ z, doors, cut }: { z: number; doors: Range[]; cut: boolean }) {
  const out = Math.sign(z) * 0.035;
  const skirt = segments(-HALF_L, HALF_L, [...WHEEL_GAPS, ...doors]);
  const belt = segments(-HALF_L, HALF_L, doors);
  const inDoor = (x: number) => doors.some(([a, b]) => x > a - 0.1 && x < b + 0.1);
  return (
    <group>
      {skirt.map((r) => (
        <Panel key={`s${r[0]}`} x={r} y={[Y.skirt, Y.belt]} z={z} {...PAINT_LOW} />
      ))}
      {belt.map((r) => (
        <Panel key={`b${r[0]}`} x={r} y={[Y.belt, Y.win0]} z={z} {...PAINT} />
      ))}
      {/* Franja de color a lo largo del costado */}
      {belt.map((r) => (
        <Panel key={`l${r[0]}`} x={r} y={[Y.belt + 0.05, Y.belt + 0.15]} z={z + out} d={0.01} color={C.stripe} rough={0.4} />
      ))}
      {!cut && (
        <>
          {belt.map((r) => (
            <Glass key={`g${r[0]}`} x={r} y={[Y.win0, Y.win1]} z={z} />
          ))}
          {PILLARS_X.filter((x) => !inDoor(x)).map((x) => (
            <Panel key={`p${x}`} x={[x - 0.05, x + 0.05]} y={[Y.win0, Y.win1]} z={z} d={0.08} color={C.trim} />
          ))}
          <Panel x={[-HALF_L, HALF_L]} y={[Y.win1, Y.top]} z={z} {...PAINT} />
        </>
      )}
      {/* Puertas de doble hoja (en vista interior se recortan a la altura de la cintura) */}
      {doors.map(([a, b]) => {
        const top = cut ? Y.win0 : Y.win1;
        const mid = (a + b) / 2;
        return (
          <group key={`d${a}`}>
            <Glass x={[a + 0.03, b - 0.03]} y={[Y.skirt + 0.04, top]} z={z} />
            <Panel x={[mid - 0.03, mid + 0.03]} y={[Y.skirt + 0.04, top]} z={z + out / 2} d={0.03} color={C.trim} />
            <Panel x={[a, b]} y={[Y.skirt, Y.skirt + 0.06]} z={z} d={0.08} color={C.trim} />
          </group>
        );
      })}
    </group>
  );
}

function Front() {
  const x = HALF_L;
  return (
    <group>
      <B p={[x, (Y.skirt + 1.1) / 2, 0]} s={[0.06, 1.1 - Y.skirt, W]} {...PAINT} />
      <B p={[x + 0.04, 0.42, 0]} s={[0.1, 0.2, W + 0.04]} {...PAINT_LOW} />
      <B p={[x, 1.92, 0]} s={[0.04, 1.64, W - 0.12]} color={C.glass} rough={0.08} metal={0.4} opacity={0.5} />
      {/* Letrero de ruta */}
      <B p={[x, 2.87, 0]} s={[0.06, 0.26, W]} color={C.trim} />
      <B p={[x + 0.035, 2.87, 0]} s={[0.01, 0.14, 1.6]} color="#06210f" emissive="#22c55e" glow={0.9} />
      {/* Faros */}
      {[-0.85, 0.85].map((z) => (
        <B key={z} p={[x + 0.035, 0.72, z]} s={[0.02, 0.14, 0.34]} color="#ffffff" emissive="#fff8e0" glow={0.8} />
      ))}
      {/* Franja frontal */}
      <B p={[x + 0.035, Y.belt + 0.1, 0]} s={[0.01, 0.1, W]} color={C.stripe} />
      {/* Espejos retrovisores colgantes */}
      {[-1, 1].map((side) => (
        <group key={side}>
          <B p={[x + 0.2, 2.8, side * 1.2]} s={[0.4, 0.04, 0.04]} color={C.trim} />
          <B p={[x + 0.4, 2.45, side * 1.32]} s={[0.05, 0.7, 0.04]} color={C.trim} />
          <B p={[x + 0.4, 2.0, side * 1.32]} s={[0.08, 0.5, 0.2]} color={C.trim} rough={0.4} />
        </group>
      ))}
    </group>
  );
}

function Rear() {
  const x = -HALF_L;
  return (
    <group>
      <B p={[x, (Y.skirt + Y.top) / 2, 0]} s={[0.06, Y.top - Y.skirt, W]} {...PAINT} />
      <B p={[x - 0.035, 2.25, 0]} s={[0.02, 0.6, 1.4]} color={C.glass} rough={0.08} metal={0.4} opacity={0.6} />
      {[-0.95, 0.95].map((z) => (
        <B key={z} p={[x - 0.035, 0.85, z]} s={[0.02, 0.36, 0.16]} color="#5a0d0d" emissive="#e02020" glow={0.7} />
      ))}
      <B p={[x - 0.04, 0.42, 0]} s={[0.1, 0.2, W + 0.04]} {...PAINT_LOW} />
    </group>
  );
}

function Roof({ ac }: { ac: Estado | undefined }) {
  return (
    <group>
      <RoundedBox args={[HALF_L * 2 + 0.02, 0.16, W + 0.02]} radius={0.07} smoothness={3} position={[0, Y.top + 0.06, 0]}>
        <meshStandardMaterial color={C.body} roughness={0.35} metalness={0.25} />
      </RoundedBox>
      {/* Equipo de A/C en techo, con franja de estado */}
      <RoundedBox args={[2.8, 0.38, 1.7]} radius={0.1} smoothness={3} position={[0.6, Y.top + 0.33, 0]}>
        <meshStandardMaterial color="#d3bd88" roughness={0.4} metalness={0.2} />
      </RoundedBox>
      {[-0.35, 0, 0.35].map((z) => (
        <B key={z} p={[0.6, Y.top + 0.525, z]} s={[2.3, 0.01, 0.16]} color={C.trim} />
      ))}
      <B p={[0.6, Y.top + 0.16, 0]} s={[2.86, 0.05, 1.76]} color={stateColor(ac)} emissive={stateColor(ac)} glow={0.5} />
    </group>
  );
}

// ---------------------------------------------------------------- Logo (calcomanías)
/**
 * Escudo de los Gatos Negros como calcomanía circular. circleGeometry mapea la imagen cuadrada a su
 * círculo inscrito, así que las esquinas blancas del JPG quedan fuera. Se carga desde el propio
 * dominio (CSP img-src 'self').
 */
const LOGOS: { p: V3; r: number; ry: number }[] = [
  { p: [-1.5, 0.66, HALF_W + 0.04], r: 0.3, ry: 0 }, // costado derecho, faldón
  { p: [-1.5, 0.66, -HALF_W - 0.04], r: 0.3, ry: Math.PI }, // costado izquierdo, faldón
  { p: [-HALF_L - 0.04, 1.35, 0], r: 0.42, ry: -Math.PI / 2 }, // trasera
];

// ---------------------------------------------------------------- Marca VOLVO (texto)
/**
 * Rotulación "VOLVO" en letras espaciadas, dibujada en un canvas en tiempo de ejecución (sin archivos
 * externos ni el emblema oficial). Para usar el logotipo oficial, reemplazar esta textura por una imagen
 * en src/assets/ cargada con useTexture, como el escudo de los Gatos Negros.
 */
const WORDMARK_ASPECT = 1024 / 160;
const WORDMARKS: { p: V3; w: number; ry: number }[] = [
  { p: [HALF_L + 0.045, 0.85, 0], w: 1.1, ry: Math.PI / 2 }, // frente, sobre la defensa
  { p: [2.1, 0.66, HALF_W + 0.04], w: 1.3, ry: 0 }, // costado derecho, faldón delantero
  { p: [2.1, 0.66, -HALF_W - 0.04], w: 1.3, ry: Math.PI }, // costado izquierdo
  { p: [-HALF_L - 0.045, 1.86, 0], w: 0.9, ry: -Math.PI / 2 }, // trasera, sobre el escudo
];

function useWordmarkTexture(): CanvasTexture {
  const texture = useMemo(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1024;
    canvas.height = 160;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#16181b";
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
  }, []);
  useEffect(() => () => texture.dispose(), [texture]);
  return texture;
}

function Wordmarks() {
  const map = useWordmarkTexture();
  return (
    <group>
      {WORDMARKS.map(({ p, w, ry }) => (
        <mesh key={p.join()} position={p} rotation={[0, ry, 0]}>
          <planeGeometry args={[w, w / WORDMARK_ASPECT]} />
          <meshStandardMaterial map={map} transparent alphaTest={0.3} roughness={0.4} metalness={0.3} polygonOffset polygonOffsetFactor={-1} />
        </mesh>
      ))}
    </group>
  );
}

function Logos() {
  const map = useTexture(logoUrl);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 4;
  return (
    <group>
      {LOGOS.map(({ p, r, ry }) => (
        <mesh key={p.join()} position={p} rotation={[0, ry, 0]}>
          <circleGeometry args={[r, 48]} />
          <meshStandardMaterial map={map} roughness={0.5} polygonOffset polygonOffsetFactor={-1} />
        </mesh>
      ))}
    </group>
  );
}

function Wheels() {
  return (
    <group>
      {WHEELS_X.flatMap((x) =>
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
                <meshStandardMaterial color={C.rim} roughness={0.25} metalness={0.5} />
              </mesh>
            </group>
          );
        }),
      )}
    </group>
  );
}

// ---------------------------------------------------------------- Interior
function Seat({ x, z, driver = false }: { x: number; z: number; driver?: boolean }) {
  const w = driver ? 0.5 : 0.42;
  const color = driver ? C.trim : C.seat;
  return (
    <group position={[x, Y.floor, z]}>
      <B p={[0, 0.2, 0]} s={[0.08, 0.4, 0.08]} color={C.trim} />
      <B p={[0, 0.45, 0]} s={[0.44, 0.1, w]} color={color} rough={0.85} />
      <B p={[-0.2, 0.78, 0]} s={[0.08, 0.6, w]} color={color} rough={0.85} />
    </group>
  );
}

const ROWS = [-3.9, -3.05, -2.2, -1.35, -0.5, 0.35, 1.2, 2.05, 2.9, 3.75];
const freeRight = (x: number) => !DOORS.some(([a, b]) => x > a - 0.45 && x < b + 0.45);
const POLES: [number, number][] = [
  [4.25, 0.45],
  [5.45, 0.45],
  [-0.35, 0.45],
  [0.95, 0.45],
  [2.5, 0.3],
  [-2.6, 0.3],
];

function Pole({ x, z }: { x: number; z: number }) {
  const h = 2.95 - Y.floor;
  return (
    <mesh position={[x, Y.floor + h / 2, z]}>
      <cylinderGeometry args={[0.025, 0.025, h, 12]} />
      <meshStandardMaterial color={C.pole} roughness={0.35} metalness={0.5} />
    </mesh>
  );
}

function Cabin({ sensores, wc }: { sensores?: Sensores; wc: Estado | undefined }) {
  const abierta = sensores?.wc_puerta_abierta ?? false;
  const pct = sensores?.wc_nivel_pct;
  const conTanque = pct != null; // el tubo de nivel solo existe si el sensor está instalado
  const nivel = pct == null ? 0 : Math.min(100, Math.max(0, pct)) / 100;
  const nivelBajo = pct != null && pct < THRESHOLDS.wc_nivel_min_pct;
  const h = 2.55 - Y.floor;
  const x0 = -HALF_L + 0.08;
  const x1 = -4.5;
  const hinge = -5.2;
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
        <B p={[-0.6, h / 2, 0.04]} s={[0.04, 0.16, 0.03]} color={C.trim} />
      </group>
      {/* Inodoro */}
      <B p={[-5.5, Y.floor + 0.22, -0.8]} s={[0.5, 0.44, 0.38]} color="#ffffff" rough={0.3} />
      {/* Indicador del nivel del tanque (tubo translúcido con llenado) */}
      {conTanque && (
      <group position={[-5.6, Y.floor + 0.6, zAisle + 0.06]}>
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
  // Intensidad de las luminarias proporcional a la lectura de luz (0–400 lx → tenue–plena).
  const lux = sensores?.luz_interior_lux;
  const light = lux == null ? 0.15 : Math.min(1.6, Math.max(0.05, lux / 250));
  // Unidad sin sensores del sanitario (p. ej. urbano sin WC): no se dibuja la cabina y hay más asientos.
  const conSanitario =
    tieneSensor(sensores, "wc_nivel_pct") || tieneSensor(sensores, "wc_puerta_abierta") || tieneSensor(sensores, "wc_agua_pct");
  const conExtintor = tieneSensor(sensores, "extintor_presion_ok");
  return (
    <group>
      {/* Chasis bajo el piso y piso */}
      <B p={[0, (Y.skirt + Y.floor - 0.1) / 2, 0]} s={[HALF_L * 2 - 0.12, Y.floor - 0.1 - Y.skirt, W - 0.12]} color={C.chassis} />
      <B p={[0, Y.floor - 0.05, 0]} s={[HALF_L * 2 - 0.1, 0.1, W - 0.1]} color={C.floor} rough={0.9} />
      <B p={[0.5, Y.floor + 0.002, 0.05]} s={[9.5, 0.005, 0.5]} color="#5b626b" rough={0.9} />

      {/* Asientos */}
      {ROWS.map((x) => [-0.97, -0.52].map((z) => <Seat key={`l${x}${z}`} x={x} z={z} />))}
      {ROWS.filter(freeRight).map((x) => [0.52, 0.97].map((z) => <Seat key={`r${x}${z}`} x={x} z={z} />))}

      {/* Puesto de conducción */}
      <Seat x={5.0} z={-0.62} driver />
      <B p={[5.62, Y.floor + 0.5, -0.55]} s={[0.45, 0.5, 1.1]} color={C.trim} />
      <mesh position={[5.33, Y.floor + 0.88, -0.62]} rotation={[0, Math.PI / 2, 0.45]}>
        <torusGeometry args={[0.2, 0.025, 10, 28]} />
        <meshStandardMaterial color="#111418" />
      </mesh>
      <B p={[4.55, Y.floor + 0.65, -0.7]} s={[0.03, 1.3, 1.0]} color={C.glass} opacity={0.3} rough={0.1} />

      {/* Tubos y pasamanos */}
      {POLES.map(([x, z]) => (
        <Pole key={`${x}${z}`} x={x} z={z} />
      ))}
      {[-0.32, 0.32].map((z) => (
        <mesh key={z} position={[0, 2.65, z]} rotation={[0, 0, Math.PI / 2]}>
          <cylinderGeometry args={[0.02, 0.02, 8.6, 10]} />
          <meshStandardMaterial color={C.pole} roughness={0.35} metalness={0.5} />
        </mesh>
      ))}

      {/* Extintor junto al puesto de conducción (solo si su sensor está instalado) */}
      {conExtintor && sensores && (
        <group position={[4.75, Y.floor, -1.02]}>
          <mesh position={[0, 0.3, 0]}>
            <cylinderGeometry args={[0.09, 0.09, 0.6, 20]} />
            <meshStandardMaterial
              color="#c81e1e"
              roughness={0.35}
              emissive={stateColor(estadoSensor("extintor_presion_ok", sensores))}
              emissiveIntensity={0.15}
            />
          </mesh>
          <B p={[0, 0.66, 0]} s={[0.06, 0.12, 0.06]} color={C.trim} />
        </group>
      )}

      {conSanitario ? (
        <Cabin sensores={sensores} wc={estados.wc} />
      ) : (
        [-4.75, -5.55].map((x) => [-0.97, -0.52].map((z) => <Seat key={`t${x}${z}`} x={x} z={z} />))
      )}

      {/* Ductos de A/C con difusores coloreados por estado */}
      {[-0.98, 0.98].map((z) => (
        <group key={z}>
          <B p={[0, 2.86, z]} s={[9.4, 0.14, 0.3]} color="#dfe3e7" />
          <B
            p={[0, 2.785, z - Math.sign(z) * 0.12]}
            s={[9.2, 0.015, 0.05]}
            color={stateColor(estados.ac)}
            emissive={stateColor(estados.ac)}
            glow={0.6}
          />
        </group>
      ))}

      {/* Luminarias de techo */}
      {[-0.45, 0.45].map((z) => (
        <B key={z} p={[0, 2.95, z]} s={[9.6, 0.04, 0.1]} color="#fff6df" emissive="#ffe9b0" glow={light} />
      ))}
      {view === "interior" &&
        [-3, 0, 3].map((x) => <pointLight key={x} position={[x, 2.5, 0]} intensity={light * 2} distance={5} color="#ffe9b0" />)}
    </group>
  );
}

/** Escotilla de emergencia en el techo; se levanta cuando el sensor indica "abierta". */
function EmergencyHatch({ abierta }: { abierta: boolean }) {
  const estado: Estado = abierta ? "atencion" : "normal";
  return (
    <group position={[-2.3, Y.top + 0.15, 0.45]} rotation={[0, 0, abierta ? 0.6 : 0]}>
      <B p={[-0.45, 0.03, 0]} s={[0.9, 0.06, 0.8]} color="#d8dde2" />
      <B p={[-0.45, 0.065, 0]} s={[0.92, 0.012, 0.82]} color={stateColor(estado)} emissive={stateColor(estado)} glow={0.4} />
    </group>
  );
}

// ---------------------------------------------------------------- Etiquetas y cámara
function Tag({ position, estado, children }: { position: V3; estado: Estado | undefined; children: ReactNode }) {
  return (
    <Html position={position} center zIndexRange={[20, 0]} style={{ pointerEvents: "none" }}>
      <div className="flex items-center gap-1.5 whitespace-nowrap rounded-full border border-line bg-surface/95 px-2.5 py-1 text-xs font-medium text-ink shadow-sm">
        <span className="size-2 rounded-full" style={{ background: stateColor(estado) }} />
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
}: {
  view: TwinView;
  reducedMotion: boolean;
  apiRef?: MutableRefObject<TwinApi | null>;
}) {
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as unknown as { target: Vector3; update: () => void } | null;
  const goal = useRef<(typeof CAMERA)[TwinView] | null>(null);

  useEffect(() => {
    const preset = CAMERA[view];
    if (reducedMotion && controls) {
      camera.position.copy(preset.pos);
      controls.target.copy(preset.look);
      controls.update();
      goal.current = null;
    } else {
      goal.current = preset;
    }
  }, [view, reducedMotion, camera, controls]);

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
        const preset = CAMERA[view];
        if (reducedMotion && controls) {
          camera.position.copy(preset.pos);
          controls.target.copy(preset.look);
          controls.update();
        } else {
          goal.current = preset;
        }
      },
    };
    return () => {
      apiRef.current = null;
    };
  }, [apiRef, view, reducedMotion, camera, controls]);

  useFrame((_, dt) => {
    const g = goal.current;
    if (!g || !controls) return;
    const k = 1 - Math.exp(-dt * 4);
    camera.position.lerp(g.pos, k);
    controls.target.lerp(g.look, k);
    controls.update();
    if (camera.position.distanceTo(g.pos) < 0.02) goal.current = null;
  });
  return null;
}

// ---------------------------------------------------------------- Componente
export function BusTwin3D({
  sensores,
  estados,
  view,
  rotate,
  reducedMotion,
  wheelZoom = false,
  apiRef,
  className = "h-80 w-full",
}: {
  sensores?: Sensores;
  estados: { ac?: Estado; wc?: Estado; luz?: Estado };
  view: TwinView;
  rotate: boolean;
  reducedMotion: boolean;
  /** Zoom con rueda/pellizco. Solo en pantalla completa, para no atrapar el scroll de la página. */
  wheelZoom?: boolean;
  apiRef?: MutableRefObject<TwinApi | null>;
  className?: string;
}) {
  const interior = view === "interior";
  const abierta = sensores?.wc_puerta_abierta ?? false;
  // WebGL no es legible por lectores de pantalla: el contenedor describe el mismo estado en texto.
  const descripcion =
    `Modelo 3D del autobús, vista ${view}. Aire acondicionado: ${stateText(estados.ac)}. ` +
    (tieneSensor(sensores, "wc_puerta_abierta") || tieneSensor(sensores, "wc_nivel_pct")
      ? `Sanitario: ${stateText(estados.wc)}, puerta ${abierta ? "abierta" : "cerrada"}. `
      : "") +
    `Iluminación interior: ${stateText(estados.luz)}.`;

  return (
    <div className={className} role="img" aria-label={descripcion}>
      <Canvas camera={{ position: CAMERA.exterior.pos.toArray(), fov: 35 }} dpr={[1, 2]}>
        <hemisphereLight args={["#ffffff", "#b9c0c8", 1.1]} />
        <directionalLight position={[8, 12, 6]} intensity={1.4} />
        <directionalLight position={[-6, 6, -8]} intensity={0.4} />

        <Side z={-HALF_W} doors={[]} cut={false} />
        <Side z={HALF_W} doors={DOORS} cut={interior} />
        <Front />
        <Rear />
        {!interior && <Roof ac={estados.ac} />}
        {!interior && sensores?.salida_emergencia_abierta != null && (
          <EmergencyHatch abierta={sensores.salida_emergencia_abierta} />
        )}
        <Wheels />
        <Suspense fallback={null}>
          <Logos />
        </Suspense>
        <Wordmarks />
        <Interior sensores={sensores} estados={estados} view={view} />

        {/* Una etiqueta por zona, solo si la unidad tiene ese sensor instalado */}
        {sensores?.ac_temp_c != null && (
          <Tag position={interior ? [0, 3.4, -0.98] : [0.6, 4.0, 0]} estado={estados.ac}>
            A/C {sensores.ac_temp_c.toFixed(1)} °C
          </Tag>
        )}
        {sensores && (sensores.wc_nivel_pct != null || sensores.wc_puerta_abierta != null || sensores.wc_agua_pct != null) && (
          <Tag position={interior ? [-5.2, 3.0, -0.6] : [-5.0, 3.6, -0.6]} estado={estados.wc}>
            Sanitario
            {sensores.wc_nivel_pct != null && ` ${Math.round(sensores.wc_nivel_pct)} %`}
            {sensores.wc_puerta_abierta != null && ` · ${abierta ? "abierta" : "cerrada"}`}
            {sensores.wc_agua_pct != null && ` · agua ${Math.round(sensores.wc_agua_pct)} %`}
          </Tag>
        )}
        {sensores && (sensores.cabina_temp_c != null || sensores.cabina_humedad_pct != null || sensores.cabina_co2_ppm != null) && (
          <Tag
            position={interior ? [-1.5, 2.3, 0.2] : [-1.5, 3.6, 0]}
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
        {sensores?.extintor_presion_ok != null && (
          <Tag position={interior ? [4.75, 1.9, -1.0] : [5.0, 2.4, -1.7]} estado={estadoSensor("extintor_presion_ok", sensores)}>
            Extintor · {formatValor("extintor_presion_ok", sensores).toLowerCase()}
          </Tag>
        )}
        {sensores?.salida_emergencia_abierta != null && (
          <Tag position={[-2.75, interior ? 3.3 : 3.95, 0.45]} estado={estadoSensor("salida_emergencia_abierta", sensores)}>
            Salida emergencia · {formatValor("salida_emergencia_abierta", sensores).toLowerCase()}
          </Tag>
        )}
        {sensores?.luz_interior_lux != null && (
          <Tag position={interior ? [2.8, 3.4, 0.45] : [3.6, 3.6, 0]} estado={estados.luz}>
            Luz {Math.round(sensores.luz_interior_lux)} lx
          </Tag>
        )}

        <ContactShadows position={[0, 0, 0]} scale={22} blur={2.4} opacity={0.35} far={3.5} resolution={512} />
        <OrbitControls
          makeDefault
          enablePan={false}
          enableZoom={wheelZoom}
          minDistance={MIN_DIST}
          maxDistance={MAX_DIST}
          maxPolarAngle={Math.PI / 2.05}
          autoRotate={rotate && !reducedMotion && !interior}
          autoRotateSpeed={0.5}
        />
        <CameraRig view={view} reducedMotion={reducedMotion} apiRef={apiRef} />
      </Canvas>
    </div>
  );
}
