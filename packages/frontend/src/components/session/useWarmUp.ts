import { useEffect, useRef, useState } from 'react';
import { warmSession } from '#/lib/api';
import type { SessionState } from '#/lib/dtos';

/**
 * An offline session kept open for 2 seconds starts pi (the server's warm), so its commands and footer are there
 * before anything is sent. Once per opening: a session stopped while open stays stopped. True while it starts.
 */
export function useWarmUp(
  base: string,
  state: SessionState | null,
  canDrive: boolean,
): boolean {
  const [warming, setWarming] = useState<string | null>(null);
  const decided = useRef<string | null>(null);
  const offline = state ? !state.connected && !state.readOnly : null;
  useEffect(() => {
    if (offline === false) {
      decided.current = base;
    }
    if (!canDrive || offline !== true || decided.current === base) {
      return;
    }
    const timer = setTimeout(() => {
      decided.current = base;
      setWarming(base);
      // Refused (a terminal may have it open, no daemon): it stays offline, and a prompt says why.
      warmSession(base)
        .catch(() => {})
        .finally(() => setWarming((w) => (w === base ? null : w)));
    }, 2000);
    return () => clearTimeout(timer);
  }, [base, offline, canDrive]);
  return warming === base && !state?.connected;
}
