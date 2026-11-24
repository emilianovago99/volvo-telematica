const hora = new Intl.DateTimeFormat("es-MX", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const horaCorta = new Intl.DateTimeFormat("es-MX", { hour: "2-digit", minute: "2-digit" });

export const formatHora = (iso: string) => hora.format(new Date(iso));
export const formatHoraCorta = (iso: string | number) => horaCorta.format(new Date(iso));

export function formatRelativo(iso: string, now: number): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 10) return "ahora";
  if (s < 60) return `hace ${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `hace ${m} min`;
  return `hace ${Math.round(m / 60)} h`;
}

export function formatDuracion(seg: number): string {
  if (seg < 60) return `${Math.round(seg)} s`;
  const m = Math.floor(seg / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** Códigos de rechazo del pipeline de seguridad → texto legible. */
const SECURITY_LABEL: Record<string, string> = {
  firma_invalida: "Firma HMAC inválida",
  replay_nonce: "Mensaje repetido (nonce)",
  replay_seq: "Mensaje repetido (secuencia)",
  fuera_de_ventana: "Fuera de ventana de tiempo",
  esquema_invalido: "Esquema inválido",
  payload_malformado: "Payload malformado",
  topico_no_coincide: "Tópico no coincide con el bus",
  bus_desconocido: "Bus desconocido",
  bus_no_registrado: "Bus no registrado en la flota",
};

export const securityLabel = (tipo: string) => SECURITY_LABEL[tipo] ?? tipo;
