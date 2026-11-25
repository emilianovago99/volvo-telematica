import type { usePushNotificaciones } from "../hooks/usePushNotificaciones";

/**
 * Pie del panel de notificaciones: activar avisos del sistema en ESTE navegador (llegan aunque el dashboard
 * esté cerrado). Qué alertas recibe cada rol lo decide el backend; el chofer no ve esta sección.
 * El estado (`push`) vive en la barra superior para consultarse al cargar, no solo al abrir el panel.
 */
export function PushAjustes({ push }: { push: ReturnType<typeof usePushNotificaciones> }) {
  const { estado, severidades, ocupado, error, aviso: confirmacion, correo, activar, desactivar, probar, probarCorreo } =
    push;

  if (estado === "no_aplica" || estado === "cargando") return null;

  const activo = estado === "activo";
  const alternable = estado === "activo" || estado === "inactivo";
  const que = severidades.includes("advertencia")
    ? "Alertas críticas y advertencias de tus unidades"
    : "Alertas críticas de todas las unidades";

  const aviso: Partial<Record<typeof estado, string>> = {
    sin_soporte:
      "Este navegador no admite avisos. En iPhone, agrega el dashboard a la pantalla de inicio y ábrelo desde ahí.",
    no_disponible: "El servicio de avisos no está disponible en este momento.",
    bloqueado: "Bloqueaste los avisos para este sitio. Actívalos desde el candado de la barra de direcciones.",
  };

  return (
    <div className="border-t border-line bg-canvas/60 px-4 py-3">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p id="push-titulo" className="text-sm font-medium text-ink">
            Avisos en este dispositivo
          </p>
          <p id="push-desc" className="mt-0.5 text-xs text-muted">
            {que}, aunque tengas el dashboard cerrado.
          </p>
        </div>
        {alternable && (
          <button
            role="switch"
            aria-checked={activo}
            aria-labelledby="push-titulo"
            aria-describedby="push-desc"
            disabled={ocupado}
            onClick={() => void (activo ? desactivar() : activar())}
            className="-m-2 shrink-0 p-2 disabled:cursor-progress disabled:opacity-60"
          >
            <span
              aria-hidden
              className={`relative block h-6 w-11 rounded-full transition-colors duration-200 ${
                activo ? "bg-accent" : "bg-subtle"
              }`}
            >
              <span
                className={`absolute left-0.5 top-0.5 size-5 rounded-full bg-white shadow-sm transition-transform duration-200 ${
                  activo ? "translate-x-5" : "translate-x-0"
                }`}
              />
            </span>
          </button>
        )}
      </div>

      {(activo || correo) && (
        <div className="mt-1.5 flex flex-wrap gap-x-4">
          {activo && (
            <button
              onClick={() => void probar()}
              className="-mx-1 min-h-8 rounded px-1 text-xs font-medium text-accent hover:underline"
            >
              Enviar una prueba
            </button>
          )}
          {correo && (
            <button
              onClick={() => void probarCorreo()}
              className="-mx-1 min-h-8 rounded px-1 text-xs font-medium text-accent hover:underline"
            >
              Probar correo de alertas
            </button>
          )}
        </div>
      )}
      {confirmacion && (
        <p role="status" className="mt-2 text-xs text-ok">
          {confirmacion}
        </p>
      )}
      {aviso[estado] && <p className="mt-2 text-xs text-muted">{aviso[estado]}</p>}
      {error && (
        <p role="alert" className="mt-2 text-xs font-medium text-bad">
          {error}
        </p>
      )}
    </div>
  );
}
