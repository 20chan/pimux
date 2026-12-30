import type { LiveState, ToolProgress } from '@pi-aggregator/protocol';
import type { Access } from './host';

export type { LiveState, ToolProgress };

/** GET /api/sessions item and the `state` SSE event (state fields only). */
export interface SessionState {
  connected: boolean;
  /** pi-subagents children are tailed from disk and can't be driven. */
  readOnly: boolean;
  live: LiveState | null;
  name: string | null;
  /** First user message, truncated. */
  title: string | null;
  cwd: string;
  /** `provider/modelId` */
  model: string | null;
  thinking: string | null;
  leafId: string | null;
  /** Started by the host daemon (headless): dialogs can be answered from the web. */
  daemon: boolean;
  uiRequest: UiRequest | null;
  /** The git branch of the session's folder, while pi runs. */
  branch?: string | null;
  /** What its extensions show in pi's footer (`setStatus`), key → text with ANSI colors, while pi runs. */
  statuses?: Record<string, string> | null;
}

export interface SessionSummary extends SessionState {
  id: string;
  access: Access;
  /** User prompts ("traces"). */
  prompts: number;
  /** Sum over prompts of prompt → its last reply or tool result: no idle time between prompts. */
  activeMs: number;
  hostId: string;
  hostName: string;
  parentSessionId: string | null;
  /** The session whose agent started this one (pimux_send), maybe on another machine; only in the list. */
  invokedBy?: string | null;
  runId: string | null;
  status: 'live' | 'offline';
  createdAt: string;
  updatedAt: string;
  /** Whether agents may message it (open) or only reply to its own; only from the single-session endpoint. */
  inbox?: 'open' | 'replies';
  /** Runs its subagents' results start send no notification; only from the single-session endpoint. */
  muteSubagents?: boolean;
  /** Stored on the server, with subagents; only from the single-session endpoint. */
  bytes?: number;
}

export type { UiRequest } from '@pi-aggregator/protocol';

import type { UiRequest } from '@pi-aggregator/protocol';

/** A pi session entry (docs/session-format.md); only the fields the UI reads. */
export interface PiEntry {
  type: string;
  id: string;
  parentId: string | null;
  timestamp: string;
  message?: PiMessage;
  summary?: string;
  tokensBefore?: number;
  provider?: string;
  modelId?: string;
  thinkingLevel?: string;
  customType?: string;
  content?: string | ContentBlock[];
  display?: boolean;
  /** A custom message's data (pi-subagents: the runs it reports). */
  details?: unknown;
  name?: string;
}

export interface EntryRow {
  seq: number;
  entry: PiEntry;
}

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; thinking: string; redacted?: boolean }
  | {
      type: 'toolCall';
      id: string;
      name: string;
      arguments: Record<string, unknown>;
    }
  | {
      type: 'image';
      /** base64; absent once the server moved the bytes to an artifact */
      data?: string;
      mimeType: string;
      artifactId?: string;
    };

export interface PiMessage {
  role: string;
  content?: string | ContentBlock[];
  timestamp?: number;
  // assistant
  model?: string;
  stopReason?: string;
  errorMessage?: string;
  // toolResult
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  /** What the tool returned besides its text (widget_show: the widget it showed). */
  details?: unknown;
  // bashExecution
  command?: string;
  output?: string;
  exitCode?: number;
  // custom
  customType?: string;
  display?: boolean;
  // summaries
  summary?: string;
}

/** One MCP server of a session's pi, as pi's `/mcp` lists it. */
export interface McpServer {
  name: string;
  kind: 'stdio' | 'http';
  /** Its URL, or its command line. */
  transport: string;
  /** Which mcp.json defines it: the user's or the project's. */
  source: 'user' | 'project';
  exposure: 'codemode' | 'deferred' | 'direct' | 'hidden';
  enabled: boolean;
  /** pi's connection state; absent where only the tools tell (a terminal pi). */
  state?: 'connected' | 'connecting' | 'needs-auth' | 'failed' | 'disconnected';
  /** Tools it gave this pi. */
  tools: number;
  resources?: boolean;
  error?: string;
  /** An HTTP server signing in with OAuth. */
  oauth?: boolean;
}

export interface McpStatus {
  /** States from pi itself (a daemon-run pi); false: from its config and tools (a terminal pi). */
  exact: boolean;
  servers: McpServer[];
  /** Invalid entries in mcp.json, as pi reports them. */
  errors: string[];
  /** A change was saved that this pi applies only after /reload. */
  pending: boolean;
  /** The pi runs in a terminal (pi's /mcp there is its own menu): states come from its tools. */
  terminal?: boolean;
  /** pi is still settling its servers (an unreachable one takes up to a minute): asked again shortly. */
  checking?: boolean;
}
