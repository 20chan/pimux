/**
 * Prompts the server or a widget wraps in a tag: another agent's message (`<agent-message from-host=… from-session=…
 * from-title=… reply=…>`, AgentCalls.SenderBlock) and a widget's `pi.send` (`<widget-send widget=… version=…>`,
 * widgetSendText). The transcript shows them as cards, lists as a short preview.
 */
export type TaggedPrompt =
  | {
      kind: 'agent';
      fromHost: string;
      fromSession: string | null;
      fromTitle: string | null;
      reply: boolean;
      body: string;
    }
  | { kind: 'widget'; widget: string; version: number; json: string };

const AGENT =
  /^<agent-message((?:\s+[\w-]+="[^"]*")*)>\n([\s\S]*)\n<\/agent-message>$/;
const WIDGET =
  /^<widget-send widget="([^"]*)" version="(\d+)">\n([\s\S]*)\n<\/widget-send>$/;
const OPEN = /^<(agent-message|widget-send)\b([^>]*)>\n?/;

const unescapeAttr = (v: string) =>
  v
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

function attrs(text: string) {
  const result = new Map<string, string>();
  for (const [, name, value] of text.matchAll(/([\w-]+)="([^"]*)"/g)) {
    result.set(name, unescapeAttr(value));
  }
  return result;
}

export function taggedPrompt(text: string): TaggedPrompt | undefined {
  const agent = AGENT.exec(text);
  if (agent) {
    const a = attrs(agent[1]);
    return {
      kind: 'agent',
      fromHost: a.get('from-host') ?? '',
      fromSession: a.get('from-session') || null,
      fromTitle: a.get('from-title') || null,
      reply: a.get('reply') === 'true',
      body: agent[2],
    };
  }
  const widget = WIDGET.exec(text);
  if (widget) {
    return {
      kind: 'widget',
      widget: widget[1],
      version: Number(widget[2]),
      json: widget[3],
    };
  }
  return undefined;
}

/** A tagged prompt as one line says it, also when cut short (titles are clipped): who it's from, then its text. */
export function untag(text: string): string {
  const open = OPEN.exec(text);
  if (!open) {
    // Cut inside its opening tag: only who it is from is left.
    const host = /^<agent-message\b[^>]*?\bfrom-host="([^"]*)"/.exec(text);
    return host ? `${host[1]} agent: …` : text;
  }
  const a = attrs(open[2]);
  const rest = text
    .slice(open[0].length)
    .replace(/\n?<\/(agent-message|widget-send)>$/, '');
  return open[1] === 'agent-message'
    ? `${a.get('from-host') ?? 'an'} agent: ${rest}`
    : `widget ${a.get('widget') ?? ''}: ${rest}`;
}
