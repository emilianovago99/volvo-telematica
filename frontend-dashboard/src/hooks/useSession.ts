import { useCallback, useEffect, useRef, useState } from "react";

// Sesión del operador (Keycloak → backend /api/auth). Ver backend-api/app/api/auth.py.
export type Role = "tecnico" | "responsable" | "chofer";

/** Empresa operadora con las unidades que el usuario puede ver de ella. */
export interface Empresa {
  id: string;
  nombre: string;
  buses: string[];
}

/** Paneles que el usuario puede ver (los otorga un técnico o responsable; backend: app/security/permisos.py). */
export interface Permisos {
  widgets: string[];
  exportar: boolean;
}

export interface User {
  username: string;
  role: Role;
  /** Sin permisos (backend anterior): todo lo de su rol. */
  permisos?: Permisos;
  /** Roles a los que este usuario puede otorgar permisos. */
  otorga?: Role[];
  buses: string[]; // unidades asignadas (backend-api/config/assignments.json)
  /** tecnico: todas las empresas · responsable: la suya · chofer: la suya, solo con su unidad. */
  empresas: Empresa[];
}

// Enfoque de la mentoría: el técnico es Ingeniería de Volvo y el responsable es Posventa (el cliente de la flota).
export const ROLE_NAMES: Record<Role, string> = {
  tecnico: "Ingeniería Volvo",
  responsable: "Posventa · flota",
  chofer: "Chofer",
};

export type SessionStatus = "loading" | "signed-out" | "ready" | "error";
/**
 * Por qué no hay sesión (solo con status "signed-out"):
 *  - inicial:  primera visita sin sesión → se va directo al formulario de Keycloak.
 *  - expirada: había sesión y el backend la dio por terminada (7 días sin uso, tope de 30 días, reinicio o revocada).
 *  - cerrada:  el usuario pulsó "Salir".
 */
export type SignedOutReason = "inicial" | "expirada" | "cerrada";

/** Consulta /api/auth/me al cargar y cada 15 s (detecta sesión expirada o revocada). */
export function useSession() {
  const [user, setUser] = useState<User | null>(null);
  const [status, setStatus] = useState<SessionStatus>("loading");
  const [motivo, setMotivo] = useState<SignedOutReason>("inicial");
  const tuvoSesion = useRef(false);

  useEffect(() => {
    let active = true;
    const check = async () => {
      try {
        const response = await fetch("/api/auth/me", { cache: "no-store" });
        if (!active) return;
        if (response.status === 401) {
          setUser(null);
          setStatus("signed-out");
          if (tuvoSesion.current) {
            tuvoSesion.current = false;
            setMotivo((m) => (m === "cerrada" ? m : "expirada"));
          }
        } else if (response.ok) {
          const current: User = await response.json();
          if (active) {
            tuvoSesion.current = true;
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
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const logout = useCallback(async () => {
    try {
      const response = await fetch("/api/auth/logout", { method: "POST" });
      if (!response.ok) throw new Error("No se pudo cerrar la sesión");
      tuvoSesion.current = false;
      setMotivo("cerrada");
      setUser(null);
      setStatus("signed-out");
    } catch {
      setUser(null);
      setStatus("error");
    }
  }, []);

  return { user, status, motivo, logout };
}

// ---------------------------------------------------------------- Modo demo
/**
 * Mismas empresas y unidades que backend-api/config/assignments.json, más unidades SOLO de demo
 * (VOLVO-9800-04, VOLVO-9800-05, VOLVO-9800-06) para ver la flota con situaciones distintas;
 * su configuración de sensores está en useDemoTelemetry.ts (DEMO_FLEET).
 */
export const DEMO_EMPRESAS: Empresa[] = [
  { id: "tec-laguna", nombre: "Tec Laguna", buses: ["VOLVO-9800-01", "VOLVO-9800-02", "VOLVO-9800-04"] },
  { id: "omnibus", nombre: "Omnibus", buses: ["VOLVO-9800-03", "VOLVO-9800-05", "VOLVO-9800-06"] },
];

const demoUser = (username: string, role: Role, empresas: Empresa[]): User => ({
  username,
  role,
  empresas,
  buses: empresas.flatMap((e) => e.buses),
  // Mismos valores por defecto que backend-api/app/security/permisos.py.
  permisos:
    role === "chofer"
      ? { widgets: ["alertas", "cobertura"], exportar: false }
      : role === "responsable"
        ? { widgets: ["kpis", "alertas_tiempo", "alertas_tipo", "matriz", "ranking", "bitacora", "alertas", "tendencias", "historico", "estadisticas", "cobertura"], exportar: true }
        : undefined,
});

const DEMO_USERS: Record<Role, User> = {
  tecnico: demoUser("tecnico", "tecnico", DEMO_EMPRESAS),
  responsable: demoUser("responsable", "responsable", [DEMO_EMPRESAS[0]]),
  chofer: demoUser("chofer", "chofer", [{ ...DEMO_EMPRESAS[0], buses: ["VOLVO-9800-01"] }]),
};

/**
 * Sesión ficticia para el modo demo de desarrollo (sin backend ni Keycloak).
 * El rol se elige con el parámetro: /?demo (técnico), /?demo=responsable, /?demo=chofer.
 */
export function useDemoSession() {
  const param = new URLSearchParams(location.search).get("demo");
  const user = DEMO_USERS[param && param in DEMO_USERS ? (param as Role) : "tecnico"];
  const motivo: SignedOutReason = "inicial";
  return { user: user as User | null, status: "ready" as SessionStatus, motivo, logout: async () => {} };
}
