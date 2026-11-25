import { useCallback, useEffect, useState } from "react";

// Notificaciones push del navegador (docs/notificaciones.md). El backend decide qué alertas recibe cada rol;
// aquí solo se activa o desactiva la suscripción de ESTE navegador.

export type PushEstado =
  | "cargando"
  | "no_aplica" // el rol no recibe notificaciones (chofer) o modo demo
  | "sin_soporte" // navegador sin Push API (p. ej. iPhone sin instalar como app)
  | "no_disponible" // el servicio de notificaciones no responde
  | "bloqueado" // el usuario negó el permiso en el navegador
  | "inactivo"
  | "activo";

interface Config {
  aplica: boolean;
  disponible?: boolean;
  clave_publica?: string;
  /** Qué avisos recibe este rol (texto para mostrar; lo decide el backend por rol y categoría). */
  recibe: string[];
  /** Reportes por correo que puede ver o enviar ("diario", "confiabilidad"). */
  resumenes?: TipoResumen[];
  /** El servidor tiene el correo configurado (se pueden enviar reportes). */
  correo?: boolean;
  /** Solo técnico: puede probar el correo general de alertas. */
  correo_prueba?: boolean;
}

export type TipoResumen = "diario" | "confiabilidad";

const soportado = () =>
  typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

/** Clave VAPID (base64url) → bytes, como la pide pushManager.subscribe. */
function claveABytes(base64url: string): Uint8Array {
  const relleno = "=".repeat((4 - (base64url.length % 4)) % 4);
  const b64 = (base64url + relleno).replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function registrarEnBackend(sus: PushSubscription): Promise<void> {
  const r = await fetch("/api/notificaciones/suscripcion", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(sus.toJSON()),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
}

export function usePushNotificaciones(habilitado: boolean) {
  const [estado, setEstado] = useState<PushEstado>("cargando");
  const [recibe, setRecibe] = useState<string[]>([]);
  const [resumenes, setResumenes] = useState<TipoResumen[]>([]);
  const [correoPrueba, setCorreoPrueba] = useState(false);
  const [clave, setClave] = useState<string>();
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState<string>();
  const [correo, setCorreo] = useState(false);
  const [aviso, setAviso] = useState<string>();

  useEffect(() => {
    if (!habilitado) {
      setEstado("no_aplica");
      return;
    }
    let activo = true;
    (async () => {
      try {
        const r = await fetch("/api/notificaciones", { cache: "no-store" });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const cfg: Config = await r.json();
        if (!activo) return;
        setRecibe(cfg.recibe ?? []);
        setResumenes(cfg.resumenes ?? []);
        setCorreo(Boolean(cfg.correo));
        setCorreoPrueba(Boolean(cfg.correo_prueba));
        if (!cfg.aplica) return setEstado("no_aplica");
        if (!soportado()) return setEstado("sin_soporte");
        if (!cfg.disponible || !cfg.clave_publica) return setEstado("no_disponible");
        setClave(cfg.clave_publica);
        if (Notification.permission === "denied") return setEstado("bloqueado");
        const reg = await navigator.serviceWorker.register("/sw.js");
        const sus = await reg.pushManager.getSubscription();
        if (!activo) return;
        if (sus) {
          // Re-sincroniza por si la suscripción se borró del servidor (p. ej. BD restaurada).
          await registrarEnBackend(sus).catch(() => undefined);
          setEstado("activo");
        } else {
          setEstado("inactivo");
        }
      } catch {
        if (activo) setEstado("no_disponible");
      }
    })();
    return () => {
      activo = false;
    };
  }, [habilitado]);

  /** Debe llamarse desde un clic: el navegador solo muestra el permiso ante un gesto del usuario. */
  const activar = useCallback(async () => {
    if (!clave) return;
    setOcupado(true);
    setError(undefined);
    try {
      const permiso = await Notification.requestPermission();
      if (permiso !== "granted") {
        setEstado(permiso === "denied" ? "bloqueado" : "inactivo");
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const sus =
        (await reg.pushManager.getSubscription()) ??
        (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: claveABytes(clave) }));
      await registrarEnBackend(sus);
      setEstado("activo");
    } catch {
      setError("No se pudieron activar los avisos. Inténtalo de nuevo.");
    } finally {
      setOcupado(false);
    }
  }, [clave]);

  const desactivar = useCallback(async () => {
    setOcupado(true);
    setError(undefined);
    try {
      const reg = await navigator.serviceWorker.ready;
      const sus = await reg.pushManager.getSubscription();
      if (sus) {
        await fetch("/api/notificaciones/suscripcion", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ endpoint: sus.endpoint }),
        }).catch(() => undefined);
        await sus.unsubscribe();
      }
      setEstado("inactivo");
    } catch {
      setError("No se pudieron desactivar los avisos.");
    } finally {
      setOcupado(false);
    }
  }, []);

  const probar = useCallback(async () => {
    setError(undefined);
    try {
      const r = await fetch("/api/notificaciones/prueba", { method: "POST" });
      if (!r.ok) throw new Error();
      const { enviadas } = (await r.json()) as { enviadas: number };
      if (enviadas === 0) setError("No hay navegadores suscritos para enviar la prueba.");
    } catch {
      setError("No se pudo enviar la prueba.");
    }
  }, []);

  const probarCorreo = useCallback(async () => {
    setError(undefined);
    setAviso(undefined);
    try {
      const r = await fetch("/api/notificaciones/correo-prueba", { method: "POST" });
      if (!r.ok) throw new Error();
      setAviso("Correo de prueba enviado. Puede tardar un minuto; revisa también el spam.");
    } catch {
      setError("No se pudo enviar el correo de prueba.");
    }
  }, []);

  return {
    estado, recibe, resumenes, ocupado, error, aviso, correo, correoPrueba, activar, desactivar, probar, probarCorreo,
  };
}
