// Wire protocol between pi hosts (plugin, host daemon) and Aggregator.Api: JSON text frames over one WebSocket.
// Mirrored on the server in Sockets/HostSocket.cs; keep both in sync.

export const PROTOCOL_VERSION = 1;

/** WebSocket close codes the server uses; the plugin stops reconnecting on these. */
export const CLOSE_UNAUTHORIZED = 4401;
export const CLOSE_REVOKED = 4403;

/** A pi session entry as stored in the session JSONL (`docs/session-format.md`). Opaque to the protocol. */
export interface PiEntry {
  type: string;
  id: string;
  parentId: string | null;
  timestamp: string;
  [key: string]: unknown;
}

export interface SessionInfo {
  /** pi session id (session header id). */
  id: string;
  cwd: string;
  /** Session header timestamp (ISO). */
  createdAt?: string;
  /** pi's session name (`/name`); null when it has none. */
  name?: string | null;
  /** First user message, truncated: a list label when the session has no name. */
  title?: string;
  /** `provider/modelId` */
  model?: string;
  thinking?: string;
  leafId?: string | null;
  /** Set for pi-subagents children: the parent's pi session id. */
  parentSessionId?: string;
  runId?: string;
  /** Children are tailed from disk and cannot be driven. */
  readOnly?: boolean;
}

export interface QueuedPrompt {
  mode: 'steer' | 'followUp';
  text: string;
  /**
   * Set on follow-ups held by the plugin (D33): those can be edited, reordered, removed or sent
   * now. Items without an id are in pi's own queue, which extensions can't change.
   */
  id?: string;
  /** Attached images. */
  images?: number;
}

export type QueueOp =
  'edit' | 'remove' | 'up' | 'down' | 'steer' | 'take' | 'resume';

export interface AskQuestion {
  /** One or two words, for its tab. */
  header: string;
  question: string;
  options: { label: string; description?: string }[];
  /** Several options may be picked. */
  multi?: boolean;
}

/** What the agent asks the user (the plugin's `ask_user`), open until someone answers on the web or in the terminal. */
export interface Ask {
  /** The tool call's id. */
  id: string;
  at: string;
  questions: AskQuestion[];
}

export interface LiveState {
  busy: boolean;
  /** Something is queued: pi's steer/follow-up queue or the plugin's follow-ups. */
  pending: boolean;
  /**
   * Steering in pi's queue (reconstructed from input and delivery events, as extensions can't read
   * it), then the plugin's follow-ups in delivery order.
   */
  queue?: QueuedPrompt[];
  /** Follow-ups wait after a stop, like pi's own queue; they continue after the next run. */
  queuePaused?: boolean;
  /** pi waits on a dialog only the terminal (or the host daemon) can answer. */
  waitingUi: { kind: string; title?: string } | null;
  /** Also answered from the web, in a terminal pi too; `waitingUi` is set with it. */
  ask?: Ask;
  /** How full the model's context is (pi's estimate); tokens is null right after a compaction. */
  context?: { tokens: number | null; window: number };
  /** The git branch of the session's folder (or a short commit when detached). */
  branch?: string;
  /** What the session's extensions show in pi's footer (`ctx.ui.setStatus`), key → text with ANSI colors. */
  statuses?: Record<string, string>;
  /** Fast mode applies to the model (the `@pi-plugins/fast-mode` extension's "[fast mode]" indicator is set). */
  fast?: boolean;
}

export interface ToolProgress {
  toolCallId: string;
  toolName: string;
  args?: unknown;
  partialResult?: unknown;
  done?: boolean;
  isError?: boolean;
}

export type PromptContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

export interface ModelOption {
  /** `provider/modelId` */
  id: string;
  name: string;
  reasoning: boolean;
}

/** host → server */
export type HostMessage =
  /** Host daemon: the statuses the extensions in a session's pi set (`setStatus` over RPC), key → text. */
  | { type: 'statuses'; sessionId: string; statuses: Record<string, string> }
  /** A message an extension showed with `ctx.ui.notify` (pi shows it in the terminal; not part of the session). */
  | {
      type: 'notify';
      sessionId: string;
      message: string;
      level: 'info' | 'warning' | 'error';
    }
  | {
      type: 'hello';
      token: string;
      protocol: number;
      processId: string;
      hostName: string;
      piVersion: string;
      /** The `pi-agg host` daemon itself. */
      daemon?: boolean;
      /** Set by a pi process the daemon started: that daemon's processId. Its dialogs go through the daemon. */
      managedBy?: string;
    }
  | { type: 'session'; session: SessionInfo; state?: LiveState }
  | { type: 'entries'; sessionId: string; entries: PiEntry[] }
  | {
      type: 'state';
      sessionId: string;
      state: LiveState;
      leafId?: string | null;
      model?: string;
      thinking?: string;
      name?: string | null;
      title?: string;
    }
  | {
      type: 'delta';
      sessionId: string;
      /** Partial assistant message while it streams; null clears it. */
      message?: unknown;
      tool?: ToolProgress;
    }
  | { type: 'ended'; sessionId: string }
  /** A request of the plugin's own (widgets), answered by a `reply` with the same `reqId`. */
  | { type: 'call'; reqId: string; method: string; params: unknown }
  /** Daemon: copy the sessions only on this machine's disk into the server (DiskSync). */
  | { type: 'sync' }
  /** `/pimux attach`: take this session over from the pi the host daemon runs it in. */
  | { type: 'attach'; sessionId: string }
  | {
      type: 'result';
      reqId: string;
      ok: boolean;
      data?: unknown;
      error?: string;
    }
  | { type: 'ui_request'; sessionId: string; request: UiRequest }
  | { type: 'ui_closed'; sessionId: string; requestId: string };

/** server → host */
export type ServerMessage =
  /** `asks`: it passes an agent's questions on (`ask`, `answer`); absent from older servers. */
  | { type: 'welcome'; hostId: string; hostName: string; asks?: boolean }
  | { type: 'known'; sessionId: string; entryIds: string[] }
  /** Errors a frame of a widget hit, for this session's agent (steered into its run, or waiting for the next). */
  | {
      type: 'widget_errors';
      sessionId: string;
      name: string;
      /** "global", or the project folder. */
      scope: string;
      version: number;
      errors: { text: string; by: string }[];
    }
  /** The answer to a `call`. */
  | {
      type: 'reply';
      reqId: string;
      ok: boolean;
      data?: unknown;
      error?: string;
    }
  /**
   * A pi started by the host daemon runs this session; this pi holds a copy from when it opened the
   * file and won't see later changes. It stays out of the mirror until `/pimux attach`.
   */
  | { type: 'background'; sessionId: string }
  /** Answer to `attach`: the daemon's pi has finished and stopped, so reload the file now. */
  | { type: 'attached'; sessionId: string; error?: string | null }
  | {
      type: 'prompt';
      reqId: string;
      sessionId: string;
      content: PromptContent[];
      deliverAs?: 'steer' | 'followUp';
    }
  | { type: 'abort'; reqId: string; sessionId: string }
  /** To the open `ask`: per question the picked labels, then what was typed; an empty list skips it. */
  | {
      type: 'answer';
      reqId: string;
      sessionId: string;
      askId: string;
      answers: string[][];
    }
  /** `instructions`: what the summary should keep (pi's `/compact <instructions>`). */
  | { type: 'compact'; reqId: string; sessionId: string; instructions?: string }
  /** Like `/name` in pi; an empty name clears it. */
  | { type: 'setName'; reqId: string; sessionId: string; name: string }
  | { type: 'setModel'; reqId: string; sessionId: string; model: string }
  | { type: 'setThinking'; reqId: string; sessionId: string; level: string }
  | { type: 'listModels'; reqId: string; sessionId: string }
  | { type: 'readFile'; reqId: string; sessionId: string; path: string }
  /**
   * The machine's pi packages (host daemon, owner): `list` what `settings.json` loads, `install` / `remove` a
   * `source`, `update` them all, `enable` / `disable` one (disabled: it stays installed and loads nothing).
   */
  | {
      type: 'packages';
      reqId: string;
      op: 'list' | 'install' | 'remove' | 'update' | 'enable' | 'disable';
      source?: string;
    }
  /**
   * Completions for the web composer: `file` (paths in the session's folder for `@`) or `command` (pi's commands for
   * `/`). To the session's pi with `sessionId`, or to the host daemon with `cwd` (files only) when it isn't running.
   */
  | {
      type: 'complete';
      reqId: string;
      sessionId?: string;
      cwd?: string;
      kind: 'file' | 'command';
      query: string;
    }
  /**
   * The session's MCP servers, as pi's `/mcp`: `status` lists them; `reconnect`, `login`, `logout` run `/mcp <op>
   * <server>` in that pi; `enabled` and `exposure` save to the mcp.json that defines the server (applied on reload).
   */
  | {
      type: 'mcp';
      reqId: string;
      sessionId: string;
      op: 'status' | 'reconnect' | 'login' | 'logout' | 'enabled' | 'exposure';
      server?: string;
      enabled?: boolean;
      exposure?: string;
    }
  /** pi's /reload in the session's pi (extensions, skills, prompts, themes, context files); refused while it works. */
  | { type: 'reload'; reqId: string; sessionId: string }
  /** A file attached to a web prompt, written on the machine for the agent to read (base64 `data`). Result: `{ path }`. */
  | {
      type: 'writeAttachment';
      reqId: string;
      sessionId: string;
      name: string;
      data: string;
    }
  /**
   * Read-only git in the session's folder, for widgets (`pi.git`): `log` (history, paged), `show` (one commit with its
   * patch), `status` (the working tree and its uncommitted diff). To a session's pi with `sessionId` (its own folder),
   * or to the host daemon with `cwd` when that pi isn't running.
   */
  | {
      type: 'git';
      reqId: string;
      sessionId?: string;
      cwd?: string;
      op: GitOp;
      args: Record<string, unknown>;
    }
  // host daemon (M5)
  | { type: 'listResumable'; reqId: string }
  /** Result data: `ImportedSession`, one page of entries from index `start` (default 0). */
  | { type: 'readSession'; reqId: string; file: string; start?: number }
  /** A closed session to another folder (its own is gone): its header's cwd, and its file into pi's folder for it. */
  | {
      type: 'moveSession';
      reqId: string;
      /** The file of a closed session; for one this daemon runs, its id instead. */
      file?: string;
      sessionId?: string;
      cwd: string;
    }
  /** Folders for a path being typed (new session, moving one): result `{ dirs }`, as typed with a trailing `/`. */
  | { type: 'listDirs'; reqId: string; path: string }
  /** `force` skips the check for another pi process that may have the session open. */
  | {
      type: 'spawn';
      reqId: string;
      cwd: string;
      sessionFile?: string;
      force?: boolean;
    }
  | { type: 'stop'; reqId: string; sessionId: string }
  /** Daemon sessions only (RPC `clear_queue`). Result data: `{ steering: string[]; followUp: string[] }`. */
  | { type: 'clearQueue'; reqId: string; sessionId: string }
  /**
   * The plugin's follow-up queue. `take` removes them all (result data: `{ followUp: string[] }`);
   * `steer` sends one now, into the running turn; `resume` lifts the pause after a stop.
   */
  | {
      type: 'queue';
      reqId: string;
      sessionId: string;
      op: QueueOp;
      id?: string;
      text?: string;
    }
  | { type: 'fork'; reqId: string; sessionId: string; entryId: string }
  | {
      type: 'ui_response';
      reqId: string;
      sessionId: string;
      requestId: string;
      response: UiResponse;
    };

/** pi RPC `extension_ui_request` dialogs (docs/rpc-extension-ui.md), forwarded by the host daemon. */
export interface UiRequest {
  id: string;
  method: 'select' | 'confirm' | 'input' | 'editor';
  title?: string;
  message?: string;
  options?: string[];
  placeholder?: string;
  prefill?: string;
}

export type UiResponse =
  { value: string } | { confirmed: boolean } | { cancelled: true };

/** `result.data` of `spawn`; `fork` adds the text of the forked message. */
export interface SpawnResult {
  sessionId: string;
  text?: string;
}

export interface ResumableSession {
  file: string;
  id: string;
  cwd: string;
  /** First user message, truncated. */
  title?: string;
  /** Session header timestamp (ISO). */
  createdAt?: string;
  /** File mtime: the last time pi wrote to the session. */
  modifiedAt: string;
  /** User prompts in the file ("traces"). */
  prompts: number;
  /** Sum over prompts of prompt → its last reply or tool result (no idle time between prompts). */
  activeMs?: number;
  /** Id of the file's last entry: the server has all of it once it has this one (pi only appends). */
  lastEntryId?: string;
}

/** A closed session read from disk, to mirror without starting pi. */
export interface ImportedSession {
  session: SessionInfo;
  entries: PiEntry[];
  /** `start` of the next page; null on the last one. Pages keep each frame far below the limit. */
  next: number | null;
}

/** In a spawn error: another pi may have the session open; the web offers to resume with `force`. */
export const MAYBE_OPEN = 'may have this session open';

export const MAX_FRAME_BYTES = 32 * 1024 * 1024;
export const MAX_READ_FILE_BYTES = 20 * 1024 * 1024;

export type GitOp = 'log' | 'show' | 'status';
