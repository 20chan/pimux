/**
 * Prompt history for the composer, as pi's editor has it (pi-tui `Editor`): newest first, a prompt sent again moves to
 * the front instead of being listed twice, at most 100.
 */
export const HISTORY_MAX = 100;

/** Texts oldest first (the session's prompts in order) to the history, newest first. */
export function promptHistory(texts: string[]): string[] {
  const history: string[] = [];
  for (const text of texts) {
    const trimmed = text.trim();
    if (!trimmed) {
      continue;
    }
    const existing = history.indexOf(trimmed);
    if (existing !== -1) {
      history.splice(existing, 1);
    }
    history.unshift(trimmed);
  }
  return history.slice(0, HISTORY_MAX);
}

/** A user message's text as typed: its text blocks, lines kept. */
export function messageText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  return (
    Array.isArray(content) ? (content as { type: string; text?: string }[]) : []
  )
    .filter((b) => b.type === 'text')
    .map((b) => b.text ?? '')
    .join('\n');
}

export type ArrowAction = 'previous' | 'next' | 'start' | 'end' | null;

/**
 * What Up or Down does, as in pi's editor. Up on the first visual line browses back when the box is empty, while
 * browsing, or with the caret at the very start, else goes to the start; Down on the last visual line browses forward
 * while browsing, else goes to the end. null: the caret moves a line as usual.
 */
export function arrowAction(
  key: 'ArrowUp' | 'ArrowDown',
  at: {
    empty: boolean;
    browsing: boolean;
    atStart: boolean;
    firstLine: boolean;
    lastLine: boolean;
  },
): ArrowAction {
  if (key === 'ArrowUp') {
    if (!at.firstLine) {
      return null;
    }
    return at.empty || at.browsing || at.atStart ? 'previous' : 'start';
  }
  if (!at.lastLine) {
    return null;
  }
  return at.browsing ? 'next' : 'end';
}

export interface Browsing {
  /** -1: not browsing; 0: the newest prompt, 1 an older one, … */
  index: number;
  /** What was typed before browsing began, back when going past the newest. */
  draft: { text: string; caret: number } | null;
}

export const NOT_BROWSING: Browsing = { index: -1, draft: null };

/**
 * One step through the history (-1 back, 1 forward) from `current` (the text and caret now). null: nothing there.
 * Going back puts the caret at the start of the prompt, going forward at its end; past the newest the draft returns.
 */
export function browse(
  history: string[],
  state: Browsing,
  direction: -1 | 1,
  current: { text: string; caret: number },
): { state: Browsing; text: string; caret: number } | null {
  if (history.length === 0) {
    return null;
  }
  const index = state.index - direction;
  if (index < -1 || index >= history.length) {
    return null;
  }
  const draft = state.index === -1 ? current : state.draft;
  if (index === -1) {
    return {
      state: NOT_BROWSING,
      text: draft?.text ?? '',
      caret: draft?.caret ?? 0,
    };
  }
  const text = history[index];
  return {
    state: { index, draft },
    text,
    caret: direction === -1 ? 0 : text.length,
  };
}
