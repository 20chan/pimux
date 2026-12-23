import type { WidgetDetail, WidgetPerson, WidgetSummary } from '../dtos';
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

/** Every widget of a machine, of all its projects. */
export const fetchHostWidgets = (hostId: string) =>
  api<WidgetSummary[]>(`/api/hosts/${hostId}/widgets`);

const framePath = (hostId: string, id: string, frame: string) =>
  `/api/hosts/${hostId}/widgets/${id}/frames/${frame}`;

/** This page has the frame open: sent at its load, every 15 s and on a change. Answers who has the widget open. */
export const reportWidgetFrame = (
  hostId: string,
  id: string,
  frame: string,
  body: {
    version: number;
    visible: boolean;
    value: string | null;
    sessionId: string | null;
  },
) => api<WidgetPerson[]>(framePath(hostId, id, frame), { method: 'PUT', body });

/** Survives the page closing (keepalive), so others see it gone at once rather than after a timeout. */
export const closeWidgetFrame = (hostId: string, id: string, frame: string) =>
  fetch(framePath(hostId, id, frame), {
    method: 'DELETE',
    headers: { 'X-Requested-With': 'agg' },
    keepalive: true,
  }).catch(() => undefined);

/** What the agent's `widget_run` code answered in this frame. */
export const answerWidgetRun = (
  hostId: string,
  id: string,
  frame: string,
  body: { askId: string; ok: boolean; json?: string; error?: string },
) =>
  api<void>(`${framePath(hostId, id, frame)}/answer`, { method: 'POST', body });

export const reportWidgetErrors = (
  hostId: string,
  id: string,
  body: { version: number; sessionId: string | null; texts: string[] },
) =>
  api<void>(`/api/hosts/${hostId}/widgets/${id}/errors`, {
    method: 'POST',
    body,
  });

/** A widget's `pi.git`: read-only git in the session's folder, run on its machine. */
export const widgetGit = (
  base: string,
  op: string,
  args: Record<string, unknown>,
) => api<unknown>(`${base}/git`, { method: 'POST', body: { op, args } });

/** Owner only: turn a widget off (left out of every session) or on again. */
export const setWidgetEnabled = (
  hostId: string,
  id: string,
  enabled: boolean,
) =>
  api<void>(`/api/hosts/${hostId}/widgets/${id}/enabled`, {
    method: 'PUT',
    body: { enabled },
  });
