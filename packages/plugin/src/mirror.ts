import type {
  ExtensionAPI,
  ExtensionContext,
} from '@earendil-works/pi-coding-agent';
import type {
  Ask,
  HostMessage,
  LiveState,
  ModelOption,
  PiEntry,
  PromptContent,
  QueueOp,
  ServerMessage,
  SessionInfo,
} from '@pi-aggregator/protocol';
import { readFileContent } from './files.ts';
import { FollowUpQueue, QueueTracker } from './queue.ts';
import {
  chunkEntries,
  sanitizeEntry,
  stripImages,
  toolText,
} from './sanitize.ts';

const FRAME_BYTES = 4 * 1024 * 1024;
const DELTA_MS = 120;
const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'];

type Model = NonNullable<ExtensionContext['model']>;

export class Mirror {
  private sent = new Set<string>();
  private known = false;
  private lastState = '';
  private waitingUi: LiveState['waitingUi'] = null;
  private asking: { ask: Ask; answer: (answers: string[][]) => void } | null =
    null;
  private model: Model | undefined;
  private title: string | undefined;
  private readonly queue = new QueueTracker();
  readonly followUps = new FollowUpQueue();
  private widget = '';
  private deltaTimer: NodeJS.Timeout | null = null;
  private pendingDelta: unknown;
  private toolTimers = new Map<string, NodeJS.Timeout>();
  private readonly pi: ExtensionAPI;
  private readonly ctx: ExtensionContext;
  private readonly send: (message: HostMessage) => void;

  /** Branch and extension statuses, for the web's subtitle and status line. */
  footer: {
    branch?: string;
    statuses?: Record<string, string>;
    fast?: boolean;
  } | null = null;

  constructor(
    pi: ExtensionAPI,
    ctx: ExtensionContext,
    send: (message: HostMessage) => void,
  ) {
    this.pi = pi;
    this.ctx = ctx;
    this.send = send;
    this.model = ctx.model;
  }

  get sessionId() {
    return this.ctx.sessionManager.getSessionId();
  }

  info(): SessionInfo {
    const sm = this.ctx.sessionManager;
    return {
      id: sm.getSessionId(),
      cwd: sm.getCwd(),
      createdAt: sm.getHeader()?.timestamp,
      name: this.pi.getSessionName() ?? null,
      title: this.findTitle(),
      model: this.modelId(),
      thinking: this.pi.getThinkingLevel(),
      leafId: sm.getLeafId(),
    };
  }

  /** (Re)announce after every (re)connect; the server answers with `known`. */
  announce() {
    this.known = false;
    this.lastState = '';
    this.send({ type: 'session', session: this.info(), state: this.state() });
  }

  onKnown(entryIds: string[]) {
    this.sent = new Set(entryIds);
    this.known = true;
    this.tick();
  }

  ended() {
    this.send({ type: 'ended', sessionId: this.sessionId });
  }

  /** Called after any event and on an interval: pushes new entries and changed state. */
  tick() {
    if (!this.known) {
      return;
    }
    const entries =
      this.ctx.sessionManager.getEntries() as unknown as PiEntry[];
    if (entries.length !== this.sent.size) {
      const fresh = entries.filter((e) => !this.sent.has(e.id));
      for (const chunk of chunkEntries(fresh.map(sanitizeEntry), FRAME_BYTES)) {
        this.send({
          type: 'entries',
          sessionId: this.sessionId,
          entries: chunk,
        });
      }
      for (const e of fresh) {
        this.sent.add(e.id);
      }
    }

    const state = this.state();
    const info = this.info();
    const snapshot = JSON.stringify([state, info]);
    if (snapshot !== this.lastState) {
      this.lastState = snapshot;
      this.send({
        type: 'state',
        sessionId: this.sessionId,
        state,
        leafId: info.leafId,
        model: info.model,
        thinking: info.thinking,
        name: info.name,
        title: info.title,
      });
    }
  }

  /**
   * Follow-ups typed in the terminal (or sent over RPC) are taken out of pi into the plugin's queue,
   * where the web can manage them. Other extensions' follow-ups stay with pi: they may rely on its
   * delivery inside the same run. Returns true when the input was taken.
   */
  onInput(
    text: string,
    images: PromptContent[] | undefined,
    behavior: 'steer' | 'followUp' | undefined,
    source: string,
  ) {
    if (behavior === 'followUp' && source !== 'extension') {
      this.followUps.add([
        ...(text ? [{ type: 'text' as const, text }] : []),
        ...(images ?? []),
      ]);
      this.tick();
      return true;
    }
    this.queue.onInput(text, behavior);
    this.tick();
    return false;
  }

  onRunStart() {
    this.followUps.paused = false;
  }

  onSettled(aborted: boolean) {
    if (aborted && this.followUps.items.length > 0) {
      this.followUps.paused = true;
    }
    this.tick();
    // pi reports idle right after the settled event.
    setTimeout(() => this.dispatch(), 0);
  }

  /** Hands the next follow-up to pi once it has nothing else to do. */
  dispatch() {
    if (
      this.followUps.paused ||
      this.waitingUi ||
      !this.ctx.isIdle() ||
      this.ctx.hasPendingMessages()
    ) {
      return;
    }
    const next = this.followUps.shift();
    if (next) {
      // followUp in case a run started in between: then pi queues it instead of failing.
      this.pi.sendUserMessage(toContent(next.content), {
        deliverAs: 'followUp',
        expandPromptTemplates: true,
      });
      this.tick();
    }
  }

  /** `/pimux dequeue`: like pi's dequeue key, puts the follow-ups back into the terminal editor. */
  dequeueToEditor() {
    const texts = this.followUps
      .take()
      .map((f) => FollowUpQueue.text(f.content));
    if (texts.length > 0 && this.ctx.hasUI) {
      const current = this.ctx.ui.getEditorText();
      this.ctx.ui.setEditorText(
        [...texts, current].filter((t) => t.trim()).join('\n\n'),
      );
    }
    this.tick();
    return texts.length;
  }

  onMessageStart(message: unknown) {
    if ((message as { role?: string })?.role === 'user') {
      this.queue.onUserMessage();
      this.tick();
    }
  }

  setWaitingUi(waitingUi: LiveState['waitingUi']) {
    this.waitingUi = waitingUi;
    this.tick();
  }

  /** Opens the agent's question on the web until `signal` closes it; resolves if it is answered there. */
  ask(ask: Ask, signal: AbortSignal) {
    return new Promise<string[][]>((resolve) => {
      this.asking = { ask, answer: resolve };
      signal.addEventListener('abort', () => {
        this.asking = null;
        this.tick();
      });
      this.tick();
    });
  }

  setModel(model: Model) {
    this.model = model;
    this.tick();
  }

  onMessageUpdate(message: unknown) {
    this.pendingDelta = message;
    this.deltaTimer ??= setTimeout(() => {
      this.deltaTimer = null;
      this.send({
        type: 'delta',
        sessionId: this.sessionId,
        message: stripImages(this.pendingDelta),
      });
    }, DELTA_MS);
  }

  onMessageEnd() {
    if (this.deltaTimer) {
      clearTimeout(this.deltaTimer);
      this.deltaTimer = null;
    }
    // pi saves the message only after extensions hear message_end: the saved entry goes first, then the live copy
    // is cleared, or the web shows neither for a moment (the reply blinks).
    setImmediate(() => {
      this.tick();
      this.send({ type: 'delta', sessionId: this.sessionId, message: null });
    });
  }

  onToolStart(toolCallId: string, toolName: string, args: unknown) {
    this.send({
      type: 'delta',
      sessionId: this.sessionId,
      tool: { toolCallId, toolName, args },
    });
  }

  onToolUpdate(toolCallId: string, toolName: string, partialResult: unknown) {
    if (this.toolTimers.has(toolCallId)) {
      return;
    }
    this.toolTimers.set(
      toolCallId,
      setTimeout(() => {
        this.toolTimers.delete(toolCallId);
        this.send({
          type: 'delta',
          sessionId: this.sessionId,
          tool: {
            toolCallId,
            toolName,
            partialResult: { text: toolText(partialResult) },
          },
        });
      }, DELTA_MS * 4),
    );
  }

  onToolEnd(toolCallId: string, toolName: string, isError: boolean) {
    clearTimeout(this.toolTimers.get(toolCallId));
    this.toolTimers.delete(toolCallId);
    this.send({
      type: 'delta',
      sessionId: this.sessionId,
      tool: { toolCallId, toolName, done: true, isError },
    });
  }

  stop() {
    if (this.deltaTimer) {
      clearTimeout(this.deltaTimer);
    }
    for (const timer of this.toolTimers.values()) {
      clearTimeout(timer);
    }
  }

  /** Executes one web command. The return value becomes `result.data`; throwing becomes `result.error`. */
  async handle(message: ServerMessage): Promise<unknown> {
    switch (message.type) {
      case 'prompt': {
        if (message.deliverAs === 'followUp' && !this.ctx.isIdle()) {
          this.followUps.add(message.content);
          this.tick();
          return { delivered: 'followUp' };
        }
        const content = toContent(message.content);
        const deliverAs =
          message.deliverAs ?? (this.ctx.isIdle() ? undefined : 'steer');
        this.pi.sendUserMessage(content, {
          deliverAs,
          expandPromptTemplates: true,
        });
        setTimeout(() => this.tick(), 50);
        return { delivered: deliverAs ?? 'started' };
      }
      case 'abort':
        this.ctx.abort();
        return null;
      case 'answer': {
        const open = this.asking;
        if (open?.ask.id !== message.askId) {
          throw new Error('this question is already answered or closed');
        }
        if (message.answers.length !== open.ask.questions.length) {
          throw new Error('one answer per question');
        }
        open.answer(message.answers);
        return null;
      }
      case 'queue':
        return this.queueOp(message.op, message.id, message.text);
      case 'setName':
        this.pi.setSessionName(message.name);
        this.tick();
        return null;
      case 'compact':
        this.ctx.compact(
          message.instructions
            ? { customInstructions: message.instructions }
            : undefined,
        );
        return null;
      case 'setModel': {
        const slash = message.model.indexOf('/');
        const model = this.ctx.modelRegistry.find(
          message.model.slice(0, slash),
          message.model.slice(slash + 1),
        );
        if (!model) {
          throw new Error(`unknown model ${message.model}`);
        }
        if (!(await this.pi.setModel(model))) {
          throw new Error(`no credentials for ${message.model}`);
        }
        this.setModel(model);
        return null;
      }
      case 'setThinking':
        if (!THINKING_LEVELS.includes(message.level)) {
          throw new Error(`unknown thinking level ${message.level}`);
        }
        this.pi.setThinkingLevel(
          message.level as Parameters<ExtensionAPI['setThinkingLevel']>[0],
        );
        this.tick();
        return null;
      case 'listModels':
        return {
          models: this.ctx.modelRegistry.getAvailable().map(
            (m): ModelOption => ({
              id: `${m.provider}/${m.id}`,
              name: m.name,
              reasoning: Boolean(m.reasoning),
            }),
          ),
          thinkingLevels: THINKING_LEVELS,
        };
      case 'readFile':
        return await readFileContent(
          this.ctx.sessionManager.getCwd(),
          message.path,
        );
      default:
        throw new Error(`unsupported command ${message.type}`);
    }
  }

  private findTitle() {
    if (this.title === undefined) {
      for (const entry of this.ctx.sessionManager.getEntries()) {
        const text =
          entry.type === 'message' ? firstUserText(entry.message) : undefined;
        if (text) {
          this.title = text;
          break;
        }
      }
    }
    return this.title;
  }

  private queueOp(op: QueueOp, id = '', text = '') {
    const f = this.followUps;
    switch (op) {
      case 'edit':
        f.edit(id, text);
        break;
      case 'remove':
        f.remove(id);
        break;
      case 'up':
      case 'down':
        f.move(id, op === 'up' ? -1 : 1);
        break;
      case 'steer': {
        const item = f.remove(id);
        this.pi.sendUserMessage(toContent(item.content), {
          deliverAs: this.ctx.isIdle() ? undefined : 'steer',
          expandPromptTemplates: true,
        });
        break;
      }
      case 'take':
        this.tick();
        return { followUp: f.take().map((i) => FollowUpQueue.text(i.content)) };
      case 'resume':
        f.paused = false;
        setTimeout(() => this.dispatch(), 0);
        break;
    }
    this.tick();
    return null;
  }

  /** pi's TUI shows its own queue; the plugin's follow-ups get a widget above the editor. */
  private showWidget() {
    const items = this.followUps.list;
    const lines =
      items.length === 0
        ? []
        : [
            ...items.map(
              (i) =>
                `Follow-up: ${i.text.replace(/\s+/g, ' ').slice(0, 120)}${i.images ? ` [+${i.images} image]` : ''}`,
            ),
            `↳ ${this.followUps.paused ? 'paused after stop; continues after the next run; ' : ''}/pimux dequeue to edit (or manage on the web)`,
          ];
    const key = lines.join('\n');
    if (key !== this.widget && this.ctx.hasUI) {
      this.widget = key;
      this.ctx.ui.setWidget('agg-queue', lines.length > 0 ? lines : undefined);
    }
  }

  private modelId() {
    return this.model ? `${this.model.provider}/${this.model.id}` : undefined;
  }

  private state(): LiveState {
    const piPending = this.ctx.hasPendingMessages();
    this.queue.sync(piPending);
    this.showWidget();
    return {
      busy: !this.ctx.isIdle(),
      pending: piPending || this.followUps.items.length > 0,
      queue: [...this.queue.list, ...this.followUps.list],
      queuePaused: this.followUps.paused || undefined,
      waitingUi: this.asking
        ? { kind: 'ask', title: this.asking.ask.questions[0].question }
        : this.waitingUi,
      ask: this.asking?.ask,
      context: this.context(),
      branch: this.footer?.branch,
      statuses: this.footer?.statuses,
      fast: this.footer?.fast,
    };
  }

  private context(): LiveState['context'] {
    const usage = this.ctx.getContextUsage?.();
    return usage
      ? { tokens: usage.tokens, window: usage.contextWindow }
      : undefined;
  }
}

export function firstUserText(message: unknown): string | undefined {
  const m = message as { role?: string; content?: unknown };
  if (m?.role !== 'user') {
    return undefined;
  }
  const text =
    typeof m.content === 'string'
      ? m.content
      : Array.isArray(m.content)
        ? m.content
            .filter((c: { type?: string }) => c?.type === 'text')
            .map((c: { text?: string }) => c.text ?? '')
            .join(' ')
        : '';
  // Another agent's message titles as "<host> agent: <its text>", not as its sender block.
  const from = /^<agent-message\b[^>]*\bfrom-host="([^"]*)"[^>]*>/.exec(text);
  const body = from
    ? `${from[1]} agent: ${text.slice(from[0].length).replace(/<\/agent-message>\s*$/, '')}`
    : text;
  const line = body.replace(/\s+/g, ' ').trim();
  return line ? line.slice(0, 80) : undefined;
}

function toContent(content: PromptContent[]) {
  if (content.every((c) => c.type === 'text')) {
    return content.map((c) => c.text).join('\n');
  }
  return content;
}
