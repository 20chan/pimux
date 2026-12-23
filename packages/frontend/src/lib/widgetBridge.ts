/**
 * What a widget's frame posts to the page (the bridge in `WidgetFrame.cs`), checked field by field: the frame runs
 * HTML an agent wrote, so its messages are untrusted. Anything else is no message.
 */
export const CHANNEL = 'pimux-widget';

export const SEND_MAX = 64 * 1024;
const ID_MAX = 64;
const OPS_MAX = 200;
const PRESENCE_MAX = 4096;
const GIT_ARGS_MAX = 1024;
/** What a widget's `pi.git` may ask the machine: read-only. */
export const GIT_OPS = ['log', 'show', 'status'] as const;
export type GitOp = (typeof GIT_OPS)[number];
const ANSWER_MAX = 1024 * 1024;

export type BridgeMessage =
  | { kind: 'ready' }
  | { kind: 'height'; px: number }
  | { kind: 'error'; text: string }
  | { kind: 'change'; id: string; ops: unknown[] }
  | { kind: 'send'; id: string; json: string }
  | { kind: 'presence-set'; json: string }
  | { kind: 'git'; id: string; op: GitOp; args: Record<string, unknown> }
  | { kind: 'answer'; id: string; ok: true; json?: string }
  | { kind: 'answer'; id: string; ok: false; error: string };

const isId = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= ID_MAX;

export function bridgeMessage(data: unknown): BridgeMessage | undefined {
  if (typeof data !== 'object' || data === null) {
    return undefined;
  }
  const m = data as Record<string, unknown>;
  if (m.channel !== CHANNEL) {
    return undefined;
  }
  switch (m.kind) {
    case 'ready':
      return { kind: 'ready' };
    case 'height':
      return typeof m.px === 'number' && Number.isFinite(m.px) && m.px >= 0
        ? { kind: 'height', px: m.px }
        : undefined;
    case 'error':
      return typeof m.text === 'string' && m.text !== ''
        ? { kind: 'error', text: m.text.slice(0, 2000) }
        : undefined;
    case 'change':
      // The ops themselves are the server's to check.
      return isId(m.id) &&
        Array.isArray(m.ops) &&
        m.ops.length > 0 &&
        m.ops.length <= OPS_MAX
        ? { kind: 'change', id: m.id, ops: m.ops }
        : undefined;
    case 'send':
      return isId(m.id) &&
        typeof m.json === 'string' &&
        m.json !== '' &&
        m.json.length <= SEND_MAX
        ? { kind: 'send', id: m.id, json: m.json }
        : undefined;
    case 'git':
      return isId(m.id) &&
        GIT_OPS.includes(m.op as GitOp) &&
        typeof m.args === 'object' &&
        m.args !== null &&
        !Array.isArray(m.args) &&
        JSON.stringify(m.args).length <= GIT_ARGS_MAX
        ? {
            kind: 'git',
            id: m.id,
            op: m.op as GitOp,
            args: m.args as Record<string, unknown>,
          }
        : undefined;
    case 'presence-set':
      return typeof m.json === 'string' && m.json.length <= PRESENCE_MAX
        ? { kind: 'presence-set', json: m.json }
        : undefined;
    case 'answer':
      if (!isId(m.id)) {
        return undefined;
      }
      if (m.ok === true) {
        return m.json === undefined ||
          (typeof m.json === 'string' && m.json.length <= ANSWER_MAX)
          ? { kind: 'answer', id: m.id, ok: true, json: m.json }
          : undefined;
      }
      return {
        kind: 'answer',
        id: m.id,
        ok: false,
        error: String(m.error ?? 'failed').slice(0, 2000),
      };
    default:
      return undefined;
  }
}

/** A widget's `pi.send` as the prompt the session's agent reads. */
export const widgetSendText = (name: string, version: number, json: string) =>
  `<widget-send widget="${name}" version="${version}">\n${json}\n</widget-send>`;

/** The inline frame's height: what the widget measured, within bounds. */
export const frameHeight = (px: number) => Math.min(640, Math.max(80, px));
