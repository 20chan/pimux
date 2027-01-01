import { Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';

const elapsed = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/**
 * Like pi's "Working…" line: visible right above the composer while a run is in progress. `waiting`: on a person, said so
 * instead; `children`: what they can do about it.
 */
export function WorkingBar({
  busy,
  since,
  waiting,
  children,
}: {
  busy: boolean;
  since: string | undefined;
  waiting?: string;
  children?: React.ReactNode;
}) {
  const [now, setNow] = useState(Date.now());
  // When the run's prompt isn't mirrored yet, count from when this page saw it start.
  const [seenAt, setSeenAt] = useState(Date.now());
  useEffect(() => {
    if (!busy) {
      return;
    }
    setSeenAt(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [busy]);

  if (!busy) {
    return null;
  }
  const start = since ? Math.min(new Date(since).getTime(), seenAt) : seenAt;
  return (
    <div
      className="flex flex-row items-center gap-1.5 text-sm text-yellow font-bold py-0.5"
      role="status"
    >
      {!waiting && <Loader2 size={14} className="animate-spin" />}
      {waiting ?? 'working'} {elapsed(now - start)}
      {children}
    </div>
  );
}
