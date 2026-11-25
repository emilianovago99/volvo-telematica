// Service worker del dashboard: SOLO notificaciones push (no cachea la app ni intercepta peticiones).
// El contenido lo arma el backend (app/notifications/policy.py): título, texto fijo sin valores de
// sensores, `tag` para agrupar la misma alerta y la ruta interna a abrir.

const TITULO_POR_DEFECTO = "Linked Buses";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

/** Solo rutas del propio sitio: una notificación nunca abre un dominio externo. */
function rutaInterna(url) {
  try {
    const destino = new URL(typeof url === "string" ? url : "/", self.location.origin);
    return destino.origin === self.location.origin ? destino.href : self.location.origin + "/";
  } catch {
    return self.location.origin + "/";
  }
}

self.addEventListener("push", (event) => {
  let datos = {};
  try {
    datos = event.data ? event.data.json() : {};
  } catch {
    datos = {};
  }
  const texto = (v) => (typeof v === "string" ? v.slice(0, 200) : "");
  const critica = datos.severidad === "critica";
  event.waitUntil(
    self.registration.showNotification(texto(datos.title) || TITULO_POR_DEFECTO, {
      body: texto(datos.body),
      tag: texto(datos.tag) || undefined,
      renotify: Boolean(datos.tag),
      requireInteraction: critica, // las críticas se quedan hasta que el usuario las atiende
      icon: "/notificacion-icono.png",
      badge: "/notificacion-insignia.png",
      data: { url: rutaInterna(datos.url) },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = rutaInterna(event.notification.data && event.notification.data.url);
  event.waitUntil(
    (async () => {
      const abiertas = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const propia = abiertas.find((c) => new URL(c.url).origin === self.location.origin);
      if (propia) {
        // Lleva la pestaña ya abierta al enlace del aviso (unidad o sección), no solo al frente.
        try {
          if ("navigate" in propia) await propia.navigate(url);
        } catch {
          /* ventana no controlada por este service worker: solo se enfoca */
        }
        return propia.focus();
      }
      return self.clients.openWindow(url);
    })(),
  );
});
