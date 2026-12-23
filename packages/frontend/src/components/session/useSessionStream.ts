import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { api, fetchMe, sessionPath } from '#/lib/api';
import type {
  EntryRow,
  PiMessage,
  SessionState,
  ToolProgress,
} from '#/lib/dtos';

/** Rendering markdown is what's slow (about 5 ms per long entry), so only a page at a time. */
const TAIL = 30;
const PAGE = 40;
const NOTES_MAX = 50;

export interface Note {
  id: number;
  message: string;
  level: 'info' | 'warning' | 'error';
  afterSeq: number;
}

/**
 * Live state of one transcript, fed by the session SSE stream. Mutable on purpose: changes are
 * batched to one render per animation frame. Loads from the end: the newest entries first, older
 * pages when the reader scrolls up (`loadOlder`) or jumps to an earlier prompt (`loadFrom`).
 */
export class SessionStream {
  entries = new Map<string, EntryRow>();
  /** Every user prompt of the session, loaded or not: the prompt list covers the whole session. */
  prompts = new Map<string, EntryRow>();
  /** Lowest seq loaded; older entries are fetched on demand. */
  oldestSeq = Number.POSITIVE_INFINITY;
  hasOlder = true;
  loadingOlder = false;
  readonly base: string;
  state: SessionState | null = null;
  streaming: PiMessage | null = null;
  /** Running tool calls by toolCallId (cleared when their result entry arrives). */
  tools = new Map<string, ToolProgress>();
  open = false;
  version = 0;
  lastSeq = 0;
  /** Extensions' `ctx.ui.notify` messages since the page opened, each after the newest entry when it came (not stored). */
  notes: Note[] = [];

  private listeners = new Set<() => void>();
  private frame = 0;

  constructor(base: string) {
    this.base = base;
  }

  private add(rows: EntryRow[]) {
    for (const row of rows) {
      this.onEntry(row);
    }
  }

  async loadTail() {
    const rows = await api<EntryRow[]>(`${this.base}/entries?limit=${TAIL}`);
    this.add(rows);
    this.hasOlder = rows.length === TAIL;
    this.changed();
  }

  async loadPrompts() {
    for (const row of await api<EntryRow[]>(`${this.base}/entries?role=user`)) {
      this.prompts.set(row.entry.id, row);
    }
    this.changed();
  }

  async loadOlder() {
    // Before the newest page is in, there is nothing to load "older" than.
    if (
      !this.hasOlder ||
      this.loadingOlder ||
      this.oldestSeq === Number.POSITIVE_INFINITY
    ) {
      return;
    }
    this.loadingOlder = true;
    this.changed();
    try {
      const rows = await api<EntryRow[]>(
        `${this.base}/entries?before=${this.oldestSeq}&limit=${PAGE}`,
      );
      this.add(rows);
      this.hasOlder = rows.length === PAGE;
    } finally {
      this.loadingOlder = false;
      this.changed();
    }
  }

  /** A page starting at `seq`, for a jump to an earlier prompt; what's in between stays a gap. */
  async loadFrom(seq: number) {
    this.add(
      await api<EntryRow[]>(
        `${this.base}/entries?after=${seq - 1}&limit=${PAGE}&first=true`,
      ),
    );
    this.changed();
  }

  private gaps = new Set<string>();

  /**
   * One page of a gap between loaded entries: from its upper end (`fromStart`, the reader is above
   * it, scrolling down) or from its lower end (the reader is below it).
   */
  async loadGap(after: number, before: number, fromStart: boolean) {
    const key = `${after}:${before}`;
    if (this.gaps.has(key)) {
      return;
    }
    this.gaps.add(key);
    try {
      this.add(
        await api<EntryRow[]>(
          `${this.base}/entries?after=${after}&before=${before}&limit=${PAGE}${fromStart ? '&first=true' : ''}`,
        ),
      );
    } finally {
      this.gaps.delete(key);
      this.changed();
    }
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getVersion = () => this.version;

  changed() {
    if (this.frame) {
      return;
    }
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.version++;
      for (const listener of this.listeners) {
        listener();
      }
    });
  }

  onEntry(row: EntryRow) {
    this.entries.set(row.entry.id, row);
    this.lastSeq = Math.max(this.lastSeq, row.seq);
    this.oldestSeq = Math.min(this.oldestSeq, row.seq);
    if (row.entry.message?.role === 'user') {
      this.prompts.set(row.entry.id, row);
    }
    const message = row.entry.message;
    if (message?.role === 'toolResult' && message.toolCallId) {
      this.tools.delete(message.toolCallId);
    }
    this.changed();
  }

  onDelta(delta: { message?: PiMessage | null; tool?: ToolProgress }) {
    if ('message' in delta) {
      this.streaming = delta.message ?? null;
    }
    if (delta.tool) {
      const previous = this.tools.get(delta.tool.toolCallId);
      this.tools.set(delta.tool.toolCallId, { ...previous, ...delta.tool });
    }
    this.changed();
  }

  onNotify(note: Omit<Note, 'afterSeq' | 'id'>) {
    this.notes = [
      ...this.notes.slice(-(NOTES_MAX - 1)),
      { ...note, afterSeq: this.lastSeq, id: ++this.noteId },
    ];
    this.changed();
  }

  private noteId = 0;

  onState(state: SessionState) {
    this.state = state;
    if (!state.live?.busy) {
      this.streaming = null;
    }
    this.changed();
  }
}

export function useSessionStream(hostId: string, sessionId: string) {
  const stream = useMemo(
    () => new SessionStream(sessionPath(hostId, sessionId)),
    [hostId, sessionId],
  );

  useEffect(() => {
    let source: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let closed = false;

    const connect = () => {
      if (closed) {
        return;
      }
      // EventSource resumes with Last-Event-ID itself; ?after= covers a fresh EventSource.
      source = new EventSource(
        `${sessionPath(hostId, sessionId)}/events?after=${stream.lastSeq}`,
      );
      source.onopen = () => {
        stream.open = true;
        stream.changed();
      };
      source.addEventListener('entry', (e) =>
        stream.onEntry(JSON.parse(e.data)),
      );
      source.addEventListener('delta', (e) =>
        stream.onDelta(JSON.parse(e.data)),
      );
      source.addEventListener('state', (e) =>
        stream.onState(JSON.parse(e.data)),
      );
      source.addEventListener('notify', (e) =>
        stream.onNotify(JSON.parse(e.data)),
      );
      source.onerror = () => {
        stream.open = false;
        stream.changed();
        // A non-200 answer (e.g. 401) closes EventSource for good: check auth, then retry.
        if (source?.readyState === EventSource.CLOSED && !closed) {
          void fetchMe().catch(() => {});
          retry = setTimeout(connect, 3000);
        }
      };
    };
    // The newest page over plain GET first (the service worker caches it, so it reads offline),
    // then the live stream from there; the prompt index loads alongside.
    void stream
      .loadTail()
      .catch(() => {})
      .finally(connect);
    void stream.loadPrompts().catch(() => {});

    return () => {
      closed = true;
      clearTimeout(retry);
      source?.close();
    };
  }, [stream, hostId, sessionId]);

  useSyncExternalStore(stream.subscribe, stream.getVersion);
  return stream;
}
