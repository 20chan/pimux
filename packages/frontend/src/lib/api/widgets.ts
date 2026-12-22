import type { WidgetDetail, WidgetSummary } from '../dtos';
import { api } from './http';

/** `base` is a session's API path: its host's global widgets and its project's. */
export const fetchSessionWidgets = (base: string) =>
  api<WidgetSummary[]>(`${base}/widgets`);

export const fetchWidget = (hostId: string, id: string) =>
  api<WidgetDetail>(`/api/hosts/${hostId}/widgets/${id}`);

/** A one-version address the sandboxed frame loads; it expires after a few minutes. */
export const fetchWidgetFrame = (hostId: string, id: string, version: number) =>
  api<{ url: string }>(`/api/hosts/${hostId}/widgets/${id}/frame`, {
    method: 'POST',
    body: { version },
  });

export const changeWidgetState = (hostId: string, id: string, ops: unknown[]) =>
  api<{ revision: number }>(`/api/hosts/${hostId}/widgets/${id}/state`, {
    method: 'PUT',
    body: { ops },
  });

export const pinWidget = (base: string, id: string, pinned: boolean) =>
  api<void>(`${base}/widgets/${id}/pin`, { method: 'PUT', body: { pinned } });
