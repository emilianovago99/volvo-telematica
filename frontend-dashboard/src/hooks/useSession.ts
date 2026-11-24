import { useCallback, useEffect, useState } from "react";
import { DEMO_FLEET, DEMO_SIN_DATOS } from "./useDemoTelemetry";

// Sesión del operador (Keycloak → backend /api/auth). Ver backend-api/app/api/auth.py.
export type Role = "tecnico" | "responsable" | "chofer";

export interface User {
  username: string;
  role: Role;
  buses: string[]; // unidades asignadas (backend-api/config/assignments.json)
}

export const ROLE_NAMES: Record<Role, string> = {
  tecnico: "Técnico Volvo",
  responsable: "Responsable de flota",
  chofer: "Chofer",
};

export type SessionStatus = "loading" | "signed-out" | "ready" | "error";

/** Consulta /api/auth/me al cargar y cada 15 s (detecta sesión expirada o revocada). */
export function useSession() {
  const [user, setUser] = useState<User | null>(null);
  const [status, setStatus] = useState<SessionStatus>("loading");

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
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const logout = useCallback(async () => {
    try {
      const response = await fetch("/api/auth/logout", { method: "POST" });
      if (!response.ok) throw new Error("No se pudo cerrar la sesión");
      setUser(null);
      setStatus("signed-out");
    } catch {
      setUser(null);
      setStatus("error");
    }
  }, []);

  return { user, status, logout };
}

/** Sesión ficticia para el modo demo de desarrollo (sin backend ni Keycloak). */
const DEMO_USER: User = {
  username: "demo",
  role: "tecnico",
  buses: [...DEMO_FLEET.map((b) => b.id), DEMO_SIN_DATOS],
};
export function useDemoSession() {
  return { user: DEMO_USER as User | null, status: "ready" as SessionStatus, logout: async () => {} };
}
