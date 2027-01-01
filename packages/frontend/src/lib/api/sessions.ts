import type {
  ModelOption,
  QueuedPrompt,
  QueueOp,
  SpawnResult,
  UiResponse,
} from '@pi-aggregator/protocol';
import type { McpServer, McpStatus, SessionSummary } from '../dtos';
import { api } from './http';

export const fetchSessions = () => api<SessionSummary[]>('/api/sessions');

export const sessionPath = (hostId: string, sessionId: string) =>
  `/api/hosts/${hostId}/sessions/${sessionId}`;

export const fetchSession = (hostId: string, sessionId: string) =>
  api<SessionSummary>(sessionPath(hostId, sessionId));

export type DeliverAs = QueuedPrompt['mode'];

/** Idle: starts a run. Busy: goes into pi's queue, the same one its terminal shows. */
export const sendPrompt = (
  base: string,
  body: {
    text: string;
    artifactIds: string[];
    deliverAs: DeliverAs;
    /** Start pi even if another pi seems open in the session's directory. */
    force?: boolean;
  },
) => api<{ delivered: string }>(`${base}/prompt`, { method: 'POST', body });

/** With restoreQueue, returns the queued prompts taken back, like Esc in pi's TUI. */
export const abortSession = (base: string, restoreQueue: boolean) =>
  api<{ steering: string[]; followUp: string[] } | null>(`${base}/abort`, {
    method: 'POST',
    body: { restoreQueue },
  });

export const queueOp = (base: string, id: string, op: QueueOp, text?: string) =>
  api<void>(`${base}/queue/${id}`, { method: 'POST', body: { op, text } });

export const restoreQueue = (base: string) =>
  api<{ steering: string[]; followUp: string[] }>(`${base}/queue/restore`, {
    method: 'POST',
  });

/** Empty clears the name. */
export const renameSession = (base: string, name: string) =>
  api<void>(`${base}/name`, { method: 'POST', body: { name } });

/** `instructions`: what the summary should keep (pi's `/compact <instructions>`). */
export const compactSession = (base: string, instructions?: string) =>
  api<void>(`${base}/compact`, {
    method: 'POST',
    body: instructions ? { instructions } : {},
  });

export interface FileCompletion {
  /** Relative to the session's folder; folders end with "/". */
  path: string;
  dir: boolean;
}

export interface CommandCompletion {
  name: string;
  description?: string;
  /** extension, prompt, skill, or pimux (handled by the web app). */
  source: string;
}

export const fetchModels = (base: string) =>
  api<{ models: ModelOption[]; thinkingLevels: string[] }>(`${base}/models`);

export const completeFiles = (base: string, q: string) =>
  api<FileCompletion[]>(
    `${base}/complete?kind=file&q=${encodeURIComponent(q)}`,
  );

/** `note`: why pi's own commands are missing (its pi runs an older plugin, or isn't running). */
export const completeCommands = (base: string, q: string) =>
  api<{ commands: CommandCompletion[]; note: string | null }>(
    `${base}/complete?kind=command&q=${encodeURIComponent(q)}`,
  );

export const setModel = (
  base: string,
  body: { model?: string; thinking?: string },
) => api<void>(`${base}/model`, { method: 'POST', body });

export const deleteSession = (base: string) =>
  api<void>(base, { method: 'DELETE' });

/** Hides a session (mirrored or only on disk) from the lists, or shows it again. */
export const setHidden = (base: string, hidden: boolean, title?: string) =>
  api<void>(`${base}/hidden`, { method: 'PUT', body: { hidden, title } });

export interface HiddenSession {
  id: string;
  hostId: string;
  hostName: string;
  title: string | null;
  hiddenAt: string;
}

export const fetchHidden = () => api<HiddenSession[]>('/api/hosts/hidden');

export async function uploadArtifact(base: string, file: File) {
  const form = new FormData();
  form.append('file', file);
  return await api<{ id: string; mime: string; size: number }>(
    `${base}/artifacts`,
    { method: 'POST', body: form },
  );
}

export interface ArtifactInfo {
  id: string;
  mime: string;
  size: number;
  name: string | null;
  createdAt: string;
}

/** An upload taken out of the composer before it was sent: deleted (sent ones stay). */
export const dropUpload = (base: string, id: string) =>
  api<void>(`${base}/artifacts/${id}`, { method: 'DELETE' });

export const fetchArtifacts = (base: string) =>
  api<ArtifactInfo[]>(`${base}/artifacts`);

/** Copies a file from the host into the session's artifacts (owner only). */
export const fetchHostFile = (base: string, path: string) =>
  api<ArtifactInfo>(`${base}/files`, { method: 'POST', body: { path } });

/** A closed session to another working directory (its own is gone). */
export const moveSession = (base: string, cwd: string) =>
  api<{ cwd: string }>(`${base}/move`, { method: 'POST', body: { cwd } });

/** pi's /reload in the session's pi: it drops and comes back while pi loads again. */
export const reloadSession = (base: string) =>
  api<void>(`${base}/reload`, { method: 'POST' });

export const stopSession = (base: string) =>
  api<void>(`${base}/stop`, { method: 'POST' });

/** Starts pi on an offline session that is open, before anything is sent; resolves once it runs. */
export const warmSession = (base: string) =>
  api<void>(`${base}/warm`, { method: 'POST' });

export const forkSession = (base: string, entryId: string) =>
  api<SpawnResult>(`${base}/fork`, { method: 'POST', body: { entryId } });

export const answerUi = (
  base: string,
  requestId: string,
  response: UiResponse,
) => api<void>(`${base}/ui`, { method: 'POST', body: { requestId, response } });

/** To the agent's open question: per question the picked labels, then what was typed; an empty list skips it. */
export const answerAsk = (base: string, askId: string, answers: string[][]) =>
  api<void>(`${base}/answer`, { method: 'POST', body: { askId, answers } });

/** A spawned or forked session is usable once its pi process has announced it. */
export async function waitForSession(hostId: string, sessionId: string) {
  for (let i = 0; i < 60; i++) {
    const session = await fetchSession(hostId, sessionId).catch(() => null);
    if (session?.connected) {
      return session;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('the new session did not come up');
}

export const setMuteSubagents = (base: string, muteSubagents: boolean) =>
  api<void>(`${base}/notifications`, {
    method: 'PUT',
    body: { muteSubagents },
  });

export const setSessionInbox = (base: string, inbox: 'open' | 'replies') =>
  api<void>(`${base}/inbox`, { method: 'PUT', body: { inbox } });

export const fetchMcp = (base: string) => api<McpStatus>(`${base}/mcp`);

/** reconnect, login, logout run pi's own `/mcp <op> <server>`; enabled and exposure edit the server's mcp.json. */
export const changeMcp = (
  base: string,
  body:
    | { op: 'reconnect' | 'login' | 'logout'; server: string }
    | { op: 'enabled'; server: string; enabled: boolean }
    | { op: 'exposure'; server: string; exposure: McpServer['exposure'] },
) => api<{ output?: string }>(`${base}/mcp`, { method: 'POST', body });
