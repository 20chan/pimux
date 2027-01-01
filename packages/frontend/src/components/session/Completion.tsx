import { cn } from '@pi-aggregator/design';
import { useQuery } from '@tanstack/react-query';
import { FileText, Folder } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { completeCommands, completeFiles, fetchModels } from '#/lib/api';
import {
  applyCompletion,
  type Completion,
  completionAt,
  filterCommands,
  matchFiles,
  matchValues,
  WEB_COMMANDS,
} from '#/lib/completion';

/** What a text box with completions needs: its ref and caret, the open list, and the keys the list takes. */
export function useCompletionBox({
  base,
  text,
  setText,
  usable,
  offline,
  filesOnly = false,
}: {
  base: string;
  text: string;
  setText: (text: string) => void;
  usable: boolean;
  offline: boolean;
  /** Only `@`: the text is not a prompt, so a command in it would not run. */
  filesOnly?: boolean;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  // Where the caret goes after a completion, set right after that render (before any next key reaches the box).
  const placeCaret = useRef<number | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs after the text a completion wrote
  useLayoutEffect(() => {
    if (placeCaret.current !== null && box.current) {
      box.current.setSelectionRange(placeCaret.current, placeCaret.current);
      placeCaret.current = null;
    }
  }, [text]);
  const completion = useCompletion(
    base,
    text,
    caret,
    usable,
    offline,
    filesOnly,
  );
  const accept = (value: string, dir = false) => {
    if (!completion.at) {
      return;
    }
    const next = applyCompletion(text, completion.at, value, dir);
    placeCaret.current = next.caret;
    setText(next.text);
    setCaret(next.caret);
    box.current?.focus();
  };
  /** True when the list took the key. */
  const onKey = (e: React.KeyboardEvent) => {
    // Suggestions for this token still on their way: Enter and Tab wait for them (Esc closes).
    if (completion.pending && (e.key === 'Enter' || e.key === 'Tab')) {
      e.preventDefault();
      return true;
    }
    if (completion.pending && e.key === 'Escape') {
      completion.dismiss();
      return true;
    }
    if (completion.open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        completion.move(e.key === 'ArrowDown' ? 1 : -1);
        return true;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        const item = completion.items[completion.index];
        accept(item.value, item.dir);
        return true;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        completion.dismiss();
        return true;
      }
    }
    return false;
  };
  return { box, setCaret, placeCaret, completion, accept, onKey };
}

interface CompletionItem {
  key: string;
  /** What goes into the prompt: a path, or a command's name. */
  value: string;
  dir: boolean;
  label: string;
  detail?: string;
  tag?: string;
  /** Characters fzf matched, as positions in label and detail. */
  labelMarks?: Set<number>;
  detailMarks?: Set<number>;
}

const shift = (positions: Set<number>, by: number) =>
  new Set([...positions].map((p) => p + by));

/** Text with the characters at `marks` stressed, as fzf shows its matches. */
function Marked({ text, marks }: { text: string; marks?: Set<number> }) {
  if (!marks?.size) {
    return text;
  }
  const parts: { text: string; on: boolean; at: number }[] = [];
  for (let i = 0; i < text.length; i++) {
    const on = marks.has(i);
    const last = parts.at(-1);
    if (last?.on === on) {
      last.text += text[i];
    } else {
      parts.push({ text: text[i], on, at: i });
    }
  }
  return parts.map((p) =>
    p.on ? (
      <span key={p.at} className="text-fg font-bold">
        {p.text}
      </span>
    ) : (
      p.text
    ),
  );
}

/**
 * The suggestions for the `@`, `/` or argument the caret is in. Commands: the session's whole list, fetched once and
 * kept, filtered here as one types. Files: asked of the machine per query; while an answer is on its way the last one
 * for this token stays, narrowed here, so the list never blinks (Enter waits for the fresh answer: no stale pick).
 */
function useCompletion(
  base: string,
  text: string,
  caret: number,
  usable: boolean,
  offline: boolean,
  filesOnly: boolean,
) {
  const found = usable ? completionAt(text, caret) : undefined;
  const at = filesOnly && found?.kind !== 'file' ? undefined : found;
  const key = at ? `${at.kind}:${at.start}` : null;
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const active = Boolean(at) && key !== dismissed;
  // Files: asked on every key (the machine keeps the project's file list, so each answer is quick).
  const fileQuery = at?.kind === 'file' ? at.query : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new token, or what is typed, starts at the first item
  useEffect(() => setIndex(0), [key, at?.query]);

  // From the moment a prompt starts with "/": the list is there by the time it is wanted.
  const commands = useQuery({
    // Again once pi runs: offline, the list is the one it last had (or none).
    queryKey: ['commands', base, offline],
    queryFn: () => completeCommands(base, ''),
    enabled: usable && !filesOnly && text.startsWith('/'),
    staleTime: 60_000,
  });
  const files = useQuery({
    queryKey: ['complete', base, 'file', fileQuery],
    queryFn: () => completeFiles(base, fileQuery ?? ''),
    enabled: active && at?.kind === 'file',
    staleTime: 10_000,
  });
  // /model and /thinking values: the session's models and thinking levels (pi starts first if it is offline).
  const options = useQuery({
    queryKey: ['models', base],
    queryFn: () => fetchModels(base),
    // Also from the moment the command's name is typed: the list is there with the space.
    enabled:
      (active && at?.kind === 'argument') ||
      (usable && !filesOnly && /^\/(model|thinking)\b/.test(text)),
    staleTime: 60_000,
  });

  // The last file answer for this token, kept while the next one loads.
  const lastFiles = useRef<{
    key: string;
    data: { path: string; dir: boolean }[];
  } | null>(null);
  const freshFiles =
    at?.kind === 'file' && !files.isFetching ? files.data : undefined;
  if (freshFiles && key) {
    lastFiles.current = { key, data: freshFiles };
  }
  // Waiting: the last answer narrowed to what is typed, or as it was when that leaves nothing (no blink).
  const held =
    at?.kind === 'file' && !freshFiles && lastFiles.current?.key === key
      ? lastFiles.current.data
      : undefined;
  const narrowed = held && at ? matchFiles(held, at.query, true) : undefined;
  const shownFiles =
    at?.kind === 'file'
      ? freshFiles
        ? matchFiles(freshFiles, at.query, false)
        : narrowed?.length
          ? narrowed
          : held && matchFiles(held, '', false)
      : undefined;

  let items: CompletionItem[] = [];
  let pending = false;
  if (at?.kind === 'argument') {
    items = argumentItems(at.command, at.query, options.data);
    pending = !options.data;
  } else if (at?.kind === 'file') {
    items = (shownFiles ?? []).map(({ item: f, positions }) => {
      const trimmed = f.path.replace(/\/$/, '');
      const cut = trimmed.lastIndexOf('/') + 1;
      return {
        key: f.path,
        value: f.path,
        dir: f.dir,
        label: trimmed.slice(cut) + (f.dir ? '/' : ''),
        detail: trimmed.slice(0, cut),
        labelMarks: shift(positions, -cut),
        detailMarks: positions,
      };
    });
    pending = !freshFiles;
  } else if (at?.kind === 'command') {
    items = filterCommands(
      [...WEB_COMMANDS, ...(commands.data?.commands ?? [])],
      at.query,
    ).map(({ item: c, positions }) => ({
      key: `${c.source}:${c.name}`,
      value: c.name,
      dir: false,
      label: `/${c.name}`,
      detail: c.description,
      tag: c.source,
      // The label has a "/" before the name.
      labelMarks: shift(positions, 1),
    }));
    pending = !commands.data;
  }
  return {
    at: at as Completion | undefined,
    open: active && items.length > 0,
    pending: active && pending,
    note: at?.kind === 'command' ? (commands.data?.note ?? null) : null,
    items,
    index: Math.min(index, Math.max(0, items.length - 1)),
    move: (by: number) =>
      setIndex((i) => (i + by + items.length) % Math.max(1, items.length)),
    dismiss: () => setDismissed(key),
  };
}

/** /model's models or /thinking's levels matching what is typed, as fzf ranks them (the model by its id). */
function argumentItems(
  command: 'model' | 'thinking',
  query: string,
  data: Awaited<ReturnType<typeof fetchModels>> | undefined,
): CompletionItem[] {
  if (!data) {
    return [];
  }
  return command === 'model'
    ? matchValues(data.models, query, (m) => m.id).map(
        ({ item: m, positions }) => ({
          key: m.id,
          value: m.id,
          dir: false,
          label: m.id,
          labelMarks: positions,
          detail: m.name !== m.id ? m.name : undefined,
          tag: m.reasoning ? 'thinking' : undefined,
        }),
      )
    : matchValues(data.thinkingLevels, query, (l) => l).map(
        ({ item: l, positions }) => ({
          key: l,
          value: l,
          dir: false,
          label: l,
          labelMarks: positions,
        }),
      );
}

export function CompletionList({
  completion,
  onPick,
}: {
  completion: ReturnType<typeof useCompletion>;
  onPick: (value: string, dir: boolean) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: keeps the selected item in view as it moves
  useEffect(() => {
    list.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest' });
  }, [completion.index]);
  return (
    <div
      ref={list}
      role="listbox"
      aria-label={
        completion.at?.kind === 'file'
          ? 'files'
          : completion.at?.kind === 'argument'
            ? completion.at.command === 'model'
              ? 'models'
              : 'thinking levels'
            : 'commands'
      }
      className="absolute bottom-full left-0 right-0 mb-1 max-h-64 overflow-y-auto bg-bg border border-muted/60 z-20 text-sm"
    >
      {completion.items.map((item, i) => (
        <div
          key={item.key}
          role="option"
          tabIndex={-1}
          aria-selected={i === completion.index}
          className={cn(
            'px-2 h-7 flex flex-row items-center gap-2 cursor-pointer',
            i === completion.index ? 'bg-fg/10' : 'hover:bg-fg/5',
          )}
          // Keeps the prompt box focused; the pick happens on the click.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPick(item.value, item.dir)}
          onKeyDown={(e) => e.key === 'Enter' && onPick(item.value, item.dir)}
        >
          {completion.at?.kind === 'file' &&
            (item.dir ? (
              <Folder size={13} className="shrink-0 text-muted" />
            ) : (
              <FileText size={13} className="shrink-0 text-muted" />
            ))}
          {completion.at?.kind === 'file' ? (
            // The name first: on a narrow screen it is the folder that gets cut.
            <>
              <span className="shrink-0">
                <Marked text={item.label} marks={item.labelMarks} />
              </span>
              <span className="truncate text-muted">
                <Marked text={item.detail ?? ''} marks={item.detailMarks} />
              </span>
            </>
          ) : (
            <>
              <span className="shrink-0">
                <Marked text={item.label} marks={item.labelMarks} />
              </span>
              {item.detail && (
                <span className="truncate text-muted">{item.detail}</span>
              )}
              <span className="ml-auto shrink-0 text-xs text-muted">
                {item.tag}
              </span>
            </>
          )}
        </div>
      ))}
      {completion.note && (
        <div className="px-2 py-1 text-xs text-muted border-t border-muted/30">
          {completion.note}
        </div>
      )}
    </div>
  );
}
