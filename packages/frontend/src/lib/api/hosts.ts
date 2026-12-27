import type { ResumableSession, SpawnResult } from '@pi-aggregator/protocol';
import type { AuditEntry, HostShare, HostSummary, PairingCode } from '../dtos';
import { api } from './http';

export const fetchHosts = () => api<HostSummary[]>('/api/hosts');

export const createPairingCode = () =>
  api<PairingCode>('/api/hosts/pairing-codes', { method: 'POST' });

export const renameHost = (id: string, name: string) =>
  api<void>(`/api/hosts/${id}`, { method: 'PATCH', body: { name } });

export const revokeHost = (id: string) =>
  api<void>(`/api/hosts/${id}`, { method: 'DELETE' });

export const fetchResumable = (hostId: string) =>
  api<ResumableSession[]>(`/api/hosts/${hostId}/resumable`);

export const spawnSession = (
  hostId: string,
  body: {
    cwd: string;
    sessionFile?: string;
    sessionId?: string;
    force?: boolean;
  },
) => api<SpawnResult>(`/api/hosts/${hostId}/spawn`, { method: 'POST', body });

export const fetchShares = (hostId: string) =>
  api<HostShare[]>(`/api/hosts/${hostId}/shares`);

export const shareHost = (hostId: string, email: string, level: string) =>
  api<void>(`/api/hosts/${hostId}/shares`, {
    method: 'PUT',
    body: { email, level },
  });

export const unshareHost = (hostId: string, userId: string) =>
  api<void>(`/api/hosts/${hostId}/shares/${userId}`, { method: 'DELETE' });

export const fetchAudit = (hostId: string) =>
  api<AuditEntry[]>(`/api/hosts/${hostId}/audit`);

/** Mirrors a closed session file read-only (no pi process is started). */
export const importSession = (hostId: string, sessionFile: string) =>
  api<{ sessionId: string }>(`/api/hosts/${hostId}/import`, {
    method: 'POST',
    body: { sessionFile },
  });

export const setHostAgents = (id: string, allowed: boolean) =>
  api<void>(`/api/hosts/${id}/agents`, { method: 'PUT', body: { allowed } });

export interface PiPackage {
  source: string;
  /** Off: listed with every resource type empty (pi's object form), so it loads nothing. */
  enabled: boolean;
  /** On, but narrowed to some of its resources. */
  filtered: boolean;
  /** pimux's own plugin. */
  pimux: boolean;
  /** npm and git ones are downloaded (updatable); a local path is not. */
  kind?: 'npm' | 'git' | 'local';
  /** Installed version (package.json); undefined when not installed or from an older daemon. */
  version?: string;
}

/** Folders on a machine for a path being typed, as typed with a trailing `/` (owner, through its host daemon). */
export const fetchDirs = (hostId: string, path: string) =>
  api<{ dirs: string[] }>(
    `/api/hosts/${hostId}/dirs?path=${encodeURIComponent(path)}`,
  );

/** The machine's pi and its packages (owner, through its host daemon). */
export const fetchPackages = (hostId: string) =>
  api<{ pi?: { version?: string }; packages: PiPackage[] }>(
    `/api/hosts/${hostId}/packages`,
  );

/** Sources with a newer version than installed; asks the network, so separately. */
export const fetchPackageUpdates = (hostId: string) =>
  api<{ updates: string[] }>(`/api/hosts/${hostId}/packages/updates`);

export const changePackages = (
  hostId: string,
  body: {
    op: 'install' | 'remove' | 'update' | 'updatePi' | 'enable' | 'disable';
    source?: string;
  },
) =>
  api<{ output?: string; version?: string }>(`/api/hosts/${hostId}/packages`, {
    method: 'POST',
    body,
  });
