export type Access = 'read' | 'drive' | 'owner';

export interface HostSummary {
  id: string;
  name: string;
  /** The caller's access; anything but owner means a teammate shared it. */
  access: Access;
  ownerName: string | null;
  lastSeenAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  online: boolean;
  /** A `pi-agg host` daemon is connected: sessions can be started from the web. */
  daemon: boolean;
  /** Agents on the owner's other machines may start and prompt sessions here (pimux_send). */
  agents: boolean;
  /** The pi version its daemon runs (or its pi last reported). */
  piVersion: string | null;
}

export interface HostShare {
  userId: string;
  name: string;
  email: string;
  level: 'read' | 'drive';
  createdAt: string;
}

export interface AuditEntry {
  id: number;
  userId: string;
  userName: string;
  sessionId: string | null;
  action: string;
  ts: string;
}

export interface PairingCode {
  code: string;
  expiresAt: string;
}
