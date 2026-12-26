/**
 * The status line a session last showed (its extensions' statuses), remembered in this browser so an offline session
 * keeps its place for it: the composer doesn't jump when pi comes up. Per session, else per machine; `{}` remembers
 * that a session shows none.
 */
export type Statuses = Record<string, string>;

const key = (scope: 'session' | 'host', id: string) =>
  `agg-statusline:${scope}:${id}`;

/** Statuses worth a line: non-empty texts, sorted by key as pi's footer sorts them. */
export function statusEntries(
  statuses: Statuses | null | undefined,
): [string, string][] {
  return Object.entries(statuses ?? {})
    .filter(([, text]) => text.trim() !== '')
    .sort(([a], [b]) => a.localeCompare(b));
}

function read(storage: Storage, k: string): Statuses | null {
  try {
    const value = storage.getItem(k);
    return value === null ? null : (JSON.parse(value) as Statuses);
  } catch {
    return null;
  }
}

/** The session's last line; never seen, its machine's; null when neither is known. `{}`: it shows none. */
export function rememberedStatuses(
  storage: Storage,
  sessionKey: string,
  hostId: string | undefined,
) {
  return (
    read(storage, key('session', sessionKey)) ??
    (hostId ? read(storage, key('host', hostId)) : null)
  );
}

/** What pi showed: kept for the session, and for its machine when there was a line. */
export function rememberStatuses(
  storage: Storage,
  sessionKey: string,
  hostId: string | undefined,
  statuses: Statuses,
) {
  const shown = Object.fromEntries(statusEntries(statuses));
  storage.setItem(key('session', sessionKey), JSON.stringify(shown));
  if (hostId && Object.keys(shown).length > 0) {
    storage.setItem(key('host', hostId), JSON.stringify(shown));
  }
}
