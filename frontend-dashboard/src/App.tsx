import { useEffect, useState } from "react";
import { BusTwin3D } from "./components/BusTwin3D";
import { Panel } from "./components/Panel";
import { useLiveTelemetry } from "./hooks/useLiveTelemetry";

type Role = "tecnico" | "responsable" | "chofer";
interface User {
  username: string;
  role: Role;
  buses: string[];
}

const roleNames: Record<Role, string> = {
  tecnico: "Técnico Volvo",
  responsable: "Responsable de flota",
  chofer: "Chofer",
};

function Dashboard({ user, onLogout }: { user: User; onLogout: () => void }) {
  const { state, latest, alerts } = useLiveTelemetry();
  return (
    <div className="mx-auto max-w-7xl p-4">
      <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">Telemática de carrocería</h1>
          <p className="text-sm text-slate-400">{roleNames[user.role]} · {user.username}</p>
        </div>
        <div className="flex items-center gap-4">
          <span className="text-sm text-slate-400">WebSocket: {state}</span>
          <button className="rounded border border-slate-500 px-3 py-2" onClick={onLogout}>Cerrar sesión</button>
        </div>
      </header>
      <p className="mb-4 text-sm text-slate-400">Unidades asignadas: {user.buses.join(", ")}</p>
      <main className="grid gap-4 lg:grid-cols-3">
        <Panel title={user.role === "tecnico" ? "Gemelo digital" : "Estado de la unidad"} className="lg:col-span-2">
          <BusTwin3D sensores={latest?.sensores} />
          <p className="text-sm text-slate-400">{latest ? `Unidad: ${latest.bus_id}` : "Esperando datos de una unidad autorizada."}</p>
        </Panel>
        <Panel title={user.role === "tecnico" ? "Datos técnicos en tiempo real" : "Estado en tiempo real"}>
          {latest ? (
            <dl className="space-y-2 text-sm text-slate-300">
              <div><dt>Temperatura A/C</dt><dd>{latest.sensores.ac_temp_c} °C</dd></div>
              <div><dt>Nivel sanitario</dt><dd>{latest.sensores.wc_nivel_pct} %</dd></div>
              <div><dt>Puerta sanitario</dt><dd>{latest.sensores.wc_puerta_abierta ? "Abierta" : "Cerrada"}</dd></div>
              <div><dt>Iluminación</dt><dd>{latest.sensores.luz_interior_lux} lux</dd></div>
              {user.role === "tecnico" && <div><dt>Secuencia</dt><dd>{latest.seq}</dd></div>}
            </dl>
          ) : <p className="text-sm text-slate-400">Sin datos</p>}
        </Panel>
        <Panel title="Alertas" className="lg:col-span-3">
          <p className="text-sm text-slate-400">{alerts.length} alertas recibidas en esta sesión</p>
          {alerts.map((alert, index) => <p key={`${alert.bus_id}-${alert.seq}-${index}`}>{alert.bus_id}: {alert.mensaje}</p>)}
        </Panel>
        {user.role !== "chofer" && (
          <Panel title={user.role === "tecnico" ? "Diagnóstico" : "Resumen de flota"} className="lg:col-span-3">
            <p className="text-sm text-slate-400">El historial y los reportes están pendientes de implementación.</p>
          </Panel>
        )}
      </main>
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [status, setStatus] = useState<"loading" | "signed-out" | "ready" | "error">("loading");

  useEffect(() => {
    let active = true;
    const check = async () => {
      try {
        const response = await fetch("/api/auth/me", { cache: "no-store" });
        if (!active) return;
        if (response.status === 401) {
          setUser(null);
          setStatus("signed-out");
        } else if (response.ok) {
          const current: User = await response.json();
          if (active) {
            setUser(current);
            setStatus("ready");
          }
        } else {
          setUser(null);
          setStatus("error");
        }
      } catch {
        if (active) {
          setUser(null);
          setStatus("error");
        }
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), 15_000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  const logout = async () => {
    try {
      const response = await fetch("/api/auth/logout", { method: "POST" });
      if (!response.ok) throw new Error("No se pudo cerrar la sesión");
      setUser(null);
      setStatus("signed-out");
    } catch {
      setUser(null);
      setStatus("error");
    }
  };

  if (status === "ready" && user) return <Dashboard user={user} onLogout={() => void logout()} />;
  return (
    <main className="mx-auto max-w-xl p-8">
      <Panel title="Telemática de carrocería">
        {status === "loading" && <p>Comprobando sesión...</p>}
        {status === "signed-out" && (
          <>
            <p className="mb-4">Acceso para usuarios autorizados de la demostración.</p>
            <a className="inline-block rounded bg-blue-700 px-4 py-2 text-white" href="/api/auth/login">Iniciar sesión</a>
          </>
        )}
        {status === "error" && <p role="alert">No fue posible consultar o cerrar la sesión. Recarga la página para reintentar.</p>}
      </Panel>
    </main>
  );
}
