import type { EntryRow } from './dtos/session.ts';
import { untag } from './taggedPrompt.ts';

/**
 * Walks parent links up from `from`. A parent that isn't loaded yet is a gap (the session loads in
 * pages): the walk continues at the newest loaded entry before it. Stops at the root or a cycle.
 */
function chain(entries: Map<string, EntryRow>, from: EntryRow): EntryRow[] {
  const bySeq = [...entries.values()].sort((a, b) => a.seq - b.seq);
  const newestBefore = (seq: number) => {
    let lo = 0;
    let hi = bySeq.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (bySeq[mid].seq < seq) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return bySeq[lo - 1];
  };
  const path: EntryRow[] = [];
  const seen = new Set<string>();
  for (
    let current: EntryRow | undefined = from;
    current && !seen.has(current.entry.id);
  ) {
    seen.add(current.entry.id);
    path.push(current);
    const parentId: string | null = current.entry.parentId;
    current = parentId
      ? (entries.get(parentId) ?? newestBefore(current.seq))
      : undefined;
  }
  return path.reverse();
}

/** Where the loaded entries have a hole: `branch[i]` doesn't follow `branch[i - 1]`. */
export const gapBefore = (branch: EntryRow[], i: number) =>
  i > 0 &&
  branch[i].entry.parentId !== null &&
  branch[i].entry.parentId !== branch[i - 1].entry.id;

/**
 * The entries on the session's current branch, root first.
 * The reported leaf can lag behind freshly streamed entries, so the newest entry wins when it
 * descends from the leaf; otherwise (the user navigated back in /tree) the leaf wins.
 */
export function activeBranch(
  entries: Map<string, EntryRow>,
  leafId: string | null,
): EntryRow[] {
  let newest: EntryRow | undefined;
  for (const row of entries.values()) {
    if (!newest || row.seq > newest.seq) {
      newest = row;
    }
  }
  if (!newest) {
    return [];
  }

  const leaf = leafId ? entries.get(leafId) : undefined;
  const fromNewest = chain(entries, newest);
  if (!leaf || fromNewest.includes(leaf)) {
    return fromNewest;
  }
  return chain(entries, leaf);
}

export interface Prompt {
  entryId: string;
  /** Position in the session, loaded or not: places it among the rendered entries. */
  seq: number;
  index: number;
  text: string;
  startedAt: string;
  /** Last reply or tool result before the next prompt: when this run's work ended. Null until loaded. */
  endedAt: string | null;
}

function promptText(content: unknown): string {
  if (typeof content === 'string') {
    return untag(content).replace(/\s+/g, ' ').trim();
  }
  const blocks = Array.isArray(content)
    ? (content as { type: string; text?: string }[])
    : [];
  const text = blocks
    .filter((b) => b.type === 'text')
    .map((b) => untag(b.text ?? ''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text || (blocks.some((b) => b.type === 'image') ? '[image]' : '');
}

export function promptsOf(branch: EntryRow[]): Prompt[] {
  const prompts: Prompt[] = [];
  // The prompt whose run the following entries belong to; none across a gap (not loaded yet).
  let open: Prompt | null = null;
  branch.forEach(({ entry, seq }, i) => {
    if (gapBefore(branch, i) && open) {
      open.endedAt = null;
      open = null;
    }
    if (entry.message?.role === 'user') {
      open = {
        entryId: entry.id,
        seq,
        index: prompts.length + 1,
        text: promptText(entry.message.content),
        startedAt: entry.timestamp,
        endedAt: entry.timestamp,
      };
      prompts.push(open);
    } else if (
      open &&
      entry.timestamp &&
      // The run's work; a system stub, rename or extension entry can come much later.
      (entry.message?.role === 'assistant' ||
        entry.message?.role === 'toolResult')
    ) {
      open.endedAt = entry.timestamp;
    }
  });
  return prompts;
}

/**
 * Prompts of the whole session: loaded ones from the active branch, the rest from the prompt
 * index. A jump to an early prompt leaves a gap in the middle, so "not loaded" is per entry, not
 * "older than what's loaded". An unloaded prompt's branch is unknown, so it is always listed.
 */
export function allPrompts(
  branch: EntryRow[],
  index: Iterable<EntryRow>,
  loaded: Map<string, EntryRow>,
): Prompt[] {
  const unloaded = [...index]
    .filter((r) => !loaded.has(r.entry.id) && r.entry.message?.role === 'user')
    .map(
      (r): Prompt => ({
        entryId: r.entry.id,
        seq: r.seq,
        index: 0,
        text: promptText(r.entry.message?.content),
        startedAt: r.entry.timestamp,
        endedAt: null,
      }),
    );
  return [...unloaded, ...promptsOf(branch)]
    .sort((a, b) => a.seq - b.seq)
    .map((prompt, i) => ({ ...prompt, index: i + 1 }));
}
