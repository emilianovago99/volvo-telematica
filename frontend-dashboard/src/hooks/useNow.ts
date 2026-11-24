import { useEffect, useState } from "react";

/** Reloj que se actualiza cada `intervalMs` para textos relativos ("hace 2 min"). */
export function useNow(intervalMs = 5000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}
