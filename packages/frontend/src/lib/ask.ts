import type { AskQuestion } from '@pi-aggregator/protocol';

/** One question's answer so far. */
export interface AskDraft {
  /** Indexes of the picked options. */
  picks: number[];
  text: string;
  /** Answered or skipped. */
  done: boolean;
}

export const EMPTY_DRAFT: AskDraft = { picks: [], text: '', done: false };

/** As sent: the picked labels in the question's order, then what was typed; empty when skipped. */
export const answerOf = (question: AskQuestion, draft: AskDraft) => [
  ...question.options
    .filter((_, i) => draft.picks.includes(i))
    .map((o) => o.label),
  ...(draft.text.trim() ? [draft.text.trim()] : []),
];

/** The next question without an answer after `at`, around the end; null when all have one. */
export function nextOpen(drafts: AskDraft[], at: number) {
  for (let step = 1; step <= drafts.length; step++) {
    const i = (at + step) % drafts.length;
    if (!drafts[i].done) {
      return i;
    }
  }
  return null;
}
