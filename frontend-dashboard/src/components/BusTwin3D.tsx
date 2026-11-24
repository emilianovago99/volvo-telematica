import { OrbitControls } from "@react-three/drei";
import { Canvas } from "@react-three/fiber";
import type { Sensores } from "../types/telemetry";

/**
 * Gemelo digital esquemático del autobús. ESQUELETO: un volumen simple como marcador.
 * TODO(frontend): carrocería low-poly, zonas (A/C, WC, iluminación) coloreadas según estado de sensores.
 */
export function BusTwin3D({ sensores }: { sensores?: Sensores }) {
  const acColor = sensores && sensores.ac_temp_c > 28 ? "#f97316" : "#38bdf8";
  return (
    <div className="h-80 w-full">
      <Canvas camera={{ position: [8, 5, 8], fov: 45 }}>
        <ambientLight intensity={0.6} />
        <directionalLight position={[5, 10, 5]} intensity={1} />
        <mesh>
          <boxGeometry args={[10, 3, 2.5]} />
          <meshStandardMaterial color="#334155" wireframe />
        </mesh>
        <mesh position={[0, 1.7, 0]}>
          <boxGeometry args={[1.5, 0.4, 1]} />
          <meshStandardMaterial color={acColor} />
        </mesh>
        <OrbitControls enablePan={false} />
      </Canvas>
    </div>
  );
}
