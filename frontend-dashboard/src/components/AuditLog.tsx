import { useEffect, useState, type FormEvent } from "react";

interface AuditEvent {
  id: number;
  ocurrido_en: string;
  sujeto: string | null;
  usuario: string | null;
  rol: string | null;
  accion: string;
  recurso: string;
  estado: number;
  detalle: Record<string, unknown>;
}

interface AuditPage {
  eventos: AuditEvent[];
  siguiente: number | null;
}

const input = "h-9 rounded-lg border border-line bg-surface px-2 text-sm text-ink";
const acciones: Record<string, string> = {
  GET: "Consultar", POST: "Registrar", PUT: "Actualizar", PATCH: "Modificar",
  DELETE: "Eliminar", CONNECT: "Conectar",
};

export function AuditLog({ remoto }: { remoto: boolean }) {
  const [filters, setFilters] = useState({ desde: "", hasta: "", usuario: "", accion: "", recurso: "", resultado: "" });
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState<number | null>(null);
  const [previous, setPrevious] = useState<(number | null)[]>([]);
  const [page, setPage] = useState<AuditPage | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!remoto) return;
    const controller = new AbortController();
    const params = new URLSearchParams(query);
    if (cursor !== null) params.set("antes_id", String(cursor));
    setLoading(true);
    setError("");
    setPage(null);
    fetch(`/api/auditoria?${params}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Error ${response.status}`);
        const value: AuditPage = await response.json();
        if (!Array.isArray(value.eventos)) throw new Error("Respuesta inválida");
        setPage(value);
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Error de conexión");
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [query, cursor, remoto, revision]);

  const applyFilters = (event: FormEvent) => {
    event.preventDefault();
    if (filters.desde && filters.hasta && filters.desde > filters.hasta) {
      setError("La fecha inicial debe ser anterior a la fecha final.");
      return;
    }
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) {
      if (value) params.set(key, key === "desde" || key === "hasta" ? new Date(value).toISOString() : value);
    }
    setCursor(null);
    setPrevious([]);
    setError("");
    setQuery(params.toString());
    setRevision((value) => value + 1);
  };

  if (!remoto) return <p className="text-sm text-muted">La auditoría requiere conexión con el backend.</p>;

  return (
    <section aria-labelledby="audit-title" className="space-y-5">
      <div>
        <h1 id="audit-title" className="text-2xl font-semibold text-ink">Auditoría</h1>
        <p className="text-sm text-muted">Acciones de la aplicación, incluidas las rechazadas. Las fechas se muestran en tu zona horaria.</p>
      </div>
      <form onSubmit={applyFilters} className="flex flex-wrap items-end gap-3 rounded-xl border border-line bg-surface p-4">
        {(["desde", "hasta"] as const).map((key) => (
          <label key={key} className="grid gap-1 text-xs text-muted">
            {key === "desde" ? "Desde" : "Hasta"}
            <input className={input} type="datetime-local" value={filters[key]}
              onChange={(e) => setFilters({ ...filters, [key]: e.target.value })} />
          </label>
        ))}
        {(["usuario", "recurso"] as const).map((key) => (
          <label key={key} className="grid gap-1 text-xs text-muted">
            {key === "usuario" ? "Usuario exacto" : "Recurso"}
            <input className={input} maxLength={128} value={filters[key]}
              onChange={(e) => setFilters({ ...filters, [key]: e.target.value })} />
          </label>
        ))}
        <label className="grid gap-1 text-xs text-muted">
          Acción
          <select className={input} value={filters.accion} onChange={(e) => setFilters({ ...filters, accion: e.target.value })}>
            <option value="">Todas</option>
            {Object.entries(acciones).map(([method, label]) => <option key={method} value={method}>{label}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-xs text-muted">
          Resultado
          <select className={input} value={filters.resultado} onChange={(e) => setFilters({ ...filters, resultado: e.target.value })}>
            <option value="">Todos</option><option value="exito">Éxito</option><option value="fallo">Fallido</option>
          </select>
        </label>
        <button className="h-9 rounded-lg bg-accent px-4 text-sm font-medium text-white">Filtrar</button>
      </form>
      {loading && <p role="status" className="text-sm text-muted">Cargando auditoría…</p>}
      {error && <p role="alert" className="text-sm text-bad">No se pudo consultar la auditoría: {error}</p>}
      {page && (
        <>
          {page.eventos.length === 0 ? <p className="text-sm text-muted">No hay eventos para estos filtros.</p> : (
            <div className="overflow-auto rounded-xl border border-line bg-surface" role="region" aria-label="Eventos de auditoría" tabIndex={0}>
              <table className="w-full min-w-[800px] text-left text-sm">
                <thead><tr className="border-b border-line text-muted">
                  {["Fecha y hora", "Usuario", "Acción", "Recurso", "Resultado", "Detalle"].map((label) => (
                    <th key={label} className="px-4 py-3 font-medium">{label}</th>
                  ))}
                </tr></thead>
                <tbody>{page.eventos.map((item) => (
                  <tr key={item.id} className="border-b border-line align-top">
                    <td className="px-4 py-3 whitespace-nowrap">{new Date(item.ocurrido_en).toLocaleString()}</td>
                    <td className="px-4 py-3">{item.usuario ?? "No identificado"}{item.rol && <span className="block text-xs text-muted">{item.rol}</span>}</td>
                    <td className="px-4 py-3">{acciones[item.accion] ?? item.accion}<span className="block font-mono text-xs text-muted">{item.accion}</span></td>
                    <td className="px-4 py-3 break-all">{item.recurso}</td>
                    <td className="px-4 py-3 whitespace-nowrap">{item.estado < 400 ? "Éxito" : "Fallido"} · {item.estado}</td>
                    <td className="px-4 py-3"><details><summary className="cursor-pointer text-accent">Ver</summary>
                      <pre className="mt-2 max-w-xs overflow-auto rounded bg-canvas p-2 text-xs">{JSON.stringify({ sujeto: item.sujeto, ...item.detalle }, null, 2)}</pre>
                    </details></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
          <div className="flex gap-2">
            <button disabled={!previous.length} onClick={() => {
              setCursor(previous[previous.length - 1] ?? null);
              setPrevious(previous.slice(0, -1));
            }} className="rounded-lg border border-line px-3 py-2 text-sm disabled:opacity-40">Anterior</button>
            <button disabled={page.siguiente === null} onClick={() => {
              setPrevious([...previous, cursor]);
              setCursor(page.siguiente);
            }} className="rounded-lg border border-line px-3 py-2 text-sm disabled:opacity-40">Siguiente</button>
          </div>
        </>
      )}
    </section>
  );
}
