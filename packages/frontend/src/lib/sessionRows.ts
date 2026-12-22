import type { ResumableSession } from '@pi-aggregator/protocol';
import type {
  HostSummary,
  SessionState,
  SessionSummary,
} from './dtos/index.ts';
import { homePath } from './utils/paths.ts';
import { sessionLabel } from './utils/session.ts';

export const STATUSES = [
  'working',
  'needs input',
  'idle',
  'offline',
  'on disk',
] as const;
export type RowStatus = (typeof STATUSES)[number];

export interface SessionRow {
  id: string;
  hostId: string;
  hostName: string;
  label: string;
  cwd: string;
  status: RowStatus;
  createdAt: string | null;
  lastActiveAt: string;
  /** Active time: prompts to their last reply, summed; null when unknown. */
  durationMs: number | null;
  prompts: number;
  /** Mirrored sessions link to their page; disk sessions (`file`) are imported on open. */
  summary?: SessionSummary;
  file?: string;
  subRows: SessionRow[];
}

export function statusOf(
  s: Pick<SessionState, 'connected' | 'live' | 'uiRequest'>,
): RowStatus {
  if (!s.connected) {
    return 'offline';
  }
  if (s.live?.waitingUi || s.uiRequest) {
    return 'needs input';
  }
  return s.live?.busy ? 'working' : 'idle';
}

/**
 * Mirrored sessions (subagent children, and sessions an agent started with pimux_send, nested under the session that
 * started them) plus unmirrored disk sessions.
 */
export function buildRows(
  hosts: HostSummary[],
  sessions: SessionSummary[],
  onDisk: Map<string, ResumableSession[]>,
): SessionRow[] {
  const hostNames = new Map(hosts.map((h) => [h.id, h.name]));
  const rows = new Map<string, SessionRow>();
  for (const s of sessions) {
    rows.set(s.id, {
      id: s.id,
      hostId: s.hostId,
      hostName: hostNames.get(s.hostId) ?? s.hostName,
      label: sessionLabel(s),
      cwd: s.cwd,
      status: statusOf(s),
      createdAt: s.createdAt,
      lastActiveAt: s.updatedAt,
      durationMs: s.activeMs,
      prompts: s.prompts,
      summary: s,
      subRows: [],
    });
  }

  const roots: SessionRow[] = [];
  for (const row of rows.values()) {
    const parentId =
      row.summary?.parentSessionId ?? row.summary?.invokedBy ?? undefined;
    const parent = parentId ? rows.get(parentId) : undefined;
    (parent ? parent.subRows : roots).push(row);
  }

  for (const [hostId, list] of onDisk) {
    for (const d of list) {
      if (!rows.has(d.id)) {
        roots.push({
          id: d.id,
          hostId,
          hostName: hostNames.get(hostId) ?? '',
          label: d.title ?? homePath(d.cwd),
          cwd: d.cwd,
          status: 'on disk',
          createdAt: d.createdAt ?? null,
          lastActiveAt: d.modifiedAt,
          durationMs: d.activeMs ?? null,
          prompts: d.prompts,
          file: d.file,
          subRows: [],
        });
      }
    }
  }
  return roots;
}
