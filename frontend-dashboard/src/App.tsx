import { BusTwin3D } from "./components/BusTwin3D";
import { Panel } from "./components/Panel";
import { useLiveTelemetry } from "./hooks/useLiveTelemetry";

// ESQUELETO del layout. Cada panel es una tarea independiente del equipo Frontend (ver docs/backlog-inicial.md).
export default function App() {
  const { state, latest, alerts, securityEvents } = useLiveTelemetry();

  return (
    <div className="mx-auto max-w-7xl p-4">
      <header className="mb-4 flex items-center justify-between">
        <h1 className="text-xl font-bold">Telemática de carrocería</h1>
        <span className="text-sm text-slate-400">WebSocket: {state}</span>
      </header>

      <main className="grid gap-4 lg:grid-cols-3">
        <Panel title="Gemelo digital" className="lg:col-span-2">
          <BusTwin3D sensores={latest?.sensores} />
        </Panel>
        <Panel title="Tiempo real">
          <pre className="text-xs text-slate-300">{latest ? JSON.stringify(latest.sensores, null, 2) : "Sin datos"}</pre>
        </Panel>
        <Panel title="Tendencias" className="lg:col-span-2">
          <p className="text-sm text-slate-500">TODO: gráficas (Recharts) por variable.</p>
        </Panel>
        <Panel title="Alertas">
          <p className="text-sm text-slate-500">{alerts.length} alertas</p>
        </Panel>
        <Panel title="Bitácora de ciberseguridad" className="lg:col-span-3">
          <p className="text-sm text-slate-500">{securityEvents.length} eventos</p>
        </Panel>
      </main>
    </div>
  );
}
