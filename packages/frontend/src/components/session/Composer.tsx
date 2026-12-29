import { cn } from '@pi-aggregator/design';
import { MAYBE_OPEN } from '@pi-aggregator/protocol';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, Folder, Paperclip, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type AnsiColor, parseAnsi } from '#/lib/ansi';
import {
  abortSession,
  compactSession,
  completeCommands,
  completeFiles,
  type DeliverAs,
  dropUpload,
  fetchModels,
  reloadSession,
  renameSession,
  restoreQueue,
  sendPrompt,
  setModel,
  uploadArtifact,
} from '#/lib/api';
import { caretTop } from '#/lib/caret';
import {
  applyCompletion,
  type Completion,
  completionAt,
  filterCommands,
  matchFiles,
  matchValues,
  slashAction,
  WEB_COMMANDS,
} from '#/lib/completion';
import { takeDraft } from '#/lib/drafts';
import type { Access, SessionState } from '#/lib/dtos';
import {
  arrowAction,
  type Browsing,
  browse,
  NOT_BROWSING,
} from '#/lib/history';
import {
  rememberedStatuses,
  rememberStatuses,
  statusEntries,
} from '#/lib/statusLine';
import { buttonClass, dangerButtonClass } from '../ui';
import { QueueList } from './QueueList';

interface Attachment {
  id: string;
  /** An image's preview; null for other files, shown by name. */
  url: string | null;
  name: string;
}

export interface ComposerProps {
  base: string;
  state: SessionState | null;
  access: Access;
  /** The session's prompts, newest first, for Up and Down (pi's editor history). */
  history?: string[];
}

const isTouch = () => window.matchMedia('(pointer: coarse)').matches;
// The server's limit for an upload (SessionController.MAX_UPLOAD_BYTES).
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

/**
 * pi's editor on the web: Enter sends (steers while the agent works), Alt+Enter queues a follow-up,
 * Shift+Enter is a newline. On touch screens Enter is a newline; use the buttons.
 * Prompts go into pi's own queue, so the terminal shows them too and vice versa.
 * A prompt to an offline session starts pi on it again through the host daemon (server side).
 */
export function Composer({ base, state, access, history = [] }: ComposerProps) {
  const [text, setText] = useState(() => takeDraft(base));
  const queryClient = useQueryClient();
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  // Ids attached now, for a repeated upload (kept in step with `attachments`).
  const attached = useRef(new Set<string>());
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  // Where the caret goes after a completion, set right after that render (before any next key reaches the box).
  const placeCaret = useRef<number | null>(null);
  // Up/Down through the history, as pi's editor: any edit ends it.
  const browsing = useRef<Browsing>(NOT_BROWSING);
  // A prompt brought back from the history shows muted until it is touched (typed in, sent, or left).
  const [recalled, setRecalled] = useState(false);
  // The text of the prompt on its way, put back if it fails.
  const sent = useRef('');
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs after the text a completion wrote
  useLayoutEffect(() => {
    if (placeCaret.current !== null && box.current) {
      box.current.setSelectionRange(placeCaret.current, placeCaret.current);
      placeCaret.current = null;
    }
  }, [text]);

  const busy = state?.live?.busy ?? false;
  const queue = state?.live?.queue ?? [];
  const offline = !state?.connected;
  const usable = access !== 'read' && !state?.readOnly;

  const takeBack = (
    restored: { steering: string[]; followUp: string[] } | null,
  ) => {
    const texts = [
      ...(restored?.steering ?? []),
      ...(restored?.followUp ?? []),
    ];
    if (texts.length > 0) {
      setText((current) =>
        [...texts, current].filter((t) => t.trim()).join('\n\n'),
      );
    }
  };

  const send = useMutation({
    mutationFn: ({
      deliverAs,
      force = false,
    }: {
      deliverAs: DeliverAs;
      force?: boolean;
    }): Promise<unknown> => {
      // Cleared at once, so what is typed next is a new prompt; onError puts it back.
      sent.current = text;
      setText('');
      browsing.current = NOT_BROWSING;
      setRecalled(false);
      // pi's built-ins never reach the model as text: some are done here (as the info tab does them), the rest refused.
      const action = attachments.length === 0 ? slashAction(text) : undefined;
      if (action && 'refuse' in action) {
        if (action.complete) {
          // Opens the list of values to pick from.
          const next = `/${action.complete} `;
          placeCaret.current = next.length;
          setText(next);
          setCaret(next.length);
        }
        throw new Error(action.refuse);
      }
      const local = action;
      switch (local?.command) {
        case 'compact':
          return compactSession(base, local.instructions || undefined);
        case 'name':
          return renameSession(base, local.name);
        case 'model':
          return setModel(base, { model: local.model });
        case 'thinking':
          return setModel(base, { thinking: local.level });
        case 'reload':
          return reloadSession(base);
      }
      return sendPrompt(base, {
        text,
        artifactIds: attachments.map((a) => a.id),
        deliverAs,
        force,
      });
    },
    // Failed: the prompt comes back, unless something new was typed meanwhile.
    onError: () =>
      setText((current) => (current === '' ? sent.current : current)),
    onSuccess: () => {
      for (const a of attachments) {
        if (a.url) {
          URL.revokeObjectURL(a.url);
        }
      }
      if (attachments.length > 0) {
        void queryClient.invalidateQueries({ queryKey: ['artifacts', base] });
      }
      setAttachments([]);
      attached.current.clear();
    },
  });
  const upload = useMutation({
    mutationFn: async (files: File[]) => {
      const problems: string[] = [];
      for (const file of files) {
        const name = file.name || 'file';
        if (file.size > MAX_UPLOAD_BYTES) {
          problems.push(
            `${name} is ${(file.size / 1024 / 1024).toFixed(1)} MB; files are 20 MB at most`,
          );
          continue;
        }
        const { id } = await uploadArtifact(base, file);
        // The same bytes get the same id: a browser can hand over the previous clipboard image again on a paste.
        if (attached.current.has(id)) {
          problems.push(
            file.name === 'image.png' || file.name === ''
              ? 'duplicated paste'
              : `duplicated file: ${name}`,
          );
          continue;
        }
        attached.current.add(id);
        setAttachments((list) => [
          ...list,
          {
            id,
            url: file.type.startsWith('image/')
              ? URL.createObjectURL(file)
              : null,
            name,
          },
        ]);
      }
      if (problems.length > 0) {
        throw new Error(problems.join('; '));
      }
    },
  });
  const abort = useMutation({
    mutationFn: () => abortSession(base, true),
    onSuccess: takeBack,
  });
  const restore = useMutation({
    mutationFn: () => restoreQueue(base),
    onSuccess: takeBack,
  });

  const completion = useCompletion(base, text, caret, usable, offline);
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

  const empty = text.trim() === '' && attachments.length === 0;
  const canSend = usable && !empty && !send.isPending && !upload.isPending;
  const error = send.error ?? upload.error ?? abort.error ?? restore.error;
  const maybeOpen = send.error?.message.includes(MAYBE_OPEN);

  if (!usable) {
    return (
      <div className="text-muted text-sm py-2">
        {access === 'read'
          ? 'You can watch this session; its owner has not allowed you to prompt.'
          : 'Subagent sessions are read-only.'}
      </div>
    );
  }

  // Pasted or dropped images and files attach as the button does: images go to the model, files to the machine.
  const attach = (files: File[]) => {
    if (files.length > 0) {
      upload.mutate(files);
    }
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a drop zone for files; the button and the paste do the same
    <div
      className={cn(
        // As much below the last line (the status line) as between the box and it.
        'pt-2 pb-1 space-y-1',
        dragging && 'outline outline-1 outline-dashed outline-muted',
      )}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDragging(false);
        }
      }}
      onDrop={(e) => {
        if (e.dataTransfer.files.length > 0) {
          e.preventDefault();
          attach([...e.dataTransfer.files]);
        }
        setDragging(false);
      }}
    >
      {attachments.length > 0 && (
        <div className="flex flex-row flex-wrap gap-1">
          {attachments.map((a) => (
            <div key={a.id} className="relative">
              {a.url ? (
                <img
                  src={a.url}
                  alt={a.name}
                  className="h-16 w-16 object-cover border border-muted"
                />
              ) : (
                <div
                  className="h-16 max-w-48 px-2 flex flex-row items-center gap-1.5 border border-muted text-xs"
                  title={a.name}
                >
                  <FileText size={16} className="shrink-0 text-muted" />
                  <span className="truncate">{a.name}</span>
                </div>
              )}
              <button
                type="button"
                aria-label="remove attachment"
                className="absolute -top-1 -right-1 bg-bg border border-fg cursor-pointer"
                onClick={() => {
                  attached.current.delete(a.id);
                  setAttachments((list) => list.filter((x) => x.id !== a.id));
                  void dropUpload(base, a.id).catch(() => {});
                }}
              >
                <X size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
      <QueueList
        base={base}
        queue={queue}
        paused={Boolean(state?.live?.queuePaused)}
        onRestore={() => restore.mutate()}
        restoring={restore.isPending}
      />
      {/* One box: the prompt, then its buttons in the bottom right corner. */}
      {/* Above the box: the composer sits at the bottom, so this grows upward and the box stays put. */}
      {error && <div className="text-red text-sm">{error.message}</div>}
      {maybeOpen && (
        <button
          type="button"
          className={dangerButtonClass}
          disabled={send.isPending}
          onClick={() => send.mutate({ deliverAs: 'steer', force: true })}
        >
          start pi anyway and send
        </button>
      )}
      <div className="relative border border-muted/60 focus-within:border-fg">
        {completion.open && (
          <CompletionList
            completion={completion}
            onPick={(value, dir) => accept(value, dir)}
          />
        )}
        <textarea
          ref={box}
          value={text}
          onChange={(e) => {
            browsing.current = NOT_BROWSING;
            setRecalled(false);
            // A refusal or failure is about what was sent: editing again clears it.
            if (send.error) {
              send.reset();
            }
            setText(e.target.value);
            setCaret(e.target.selectionStart);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onPaste={(e) => {
            const files = [...e.clipboardData.files];
            if (files.length > 0) {
              e.preventDefault();
              attach(files);
            }
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) {
              return;
            }
            // Suggestions for this token still on their way: Enter and Tab wait for them (Esc closes).
            if (completion.pending && (e.key === 'Enter' || e.key === 'Tab')) {
              e.preventDefault();
              return;
            }
            if (completion.pending && e.key === 'Escape') {
              completion.dismiss();
              return;
            }
            if (completion.open) {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                completion.move(e.key === 'ArrowDown' ? 1 : -1);
                return;
              }
              if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault();
                const item = completion.items[completion.index];
                accept(item.value, item.dir);
                return;
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                completion.dismiss();
                return;
              }
            }
            if (
              (e.key === 'ArrowUp' || e.key === 'ArrowDown') &&
              !(e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
            ) {
              const el = e.currentTarget;
              const pos = el.selectionStart;
              if (pos !== el.selectionEnd) {
                return;
              }
              const top = caretTop(el, pos);
              const action = arrowAction(e.key, {
                empty: text === '',
                browsing: browsing.current.index > -1,
                atStart: pos === 0,
                firstLine: top === caretTop(el, 0),
                lastLine: top === caretTop(el, el.value.length),
              });
              if (action === 'start' || action === 'end') {
                e.preventDefault();
                const at = action === 'start' ? 0 : el.value.length;
                el.setSelectionRange(at, at);
                setCaret(at);
              } else if (action) {
                e.preventDefault();
                const step = browse(
                  history,
                  browsing.current,
                  action === 'previous' ? -1 : 1,
                  { text, caret: pos },
                );
                if (step) {
                  browsing.current = step.state;
                  setRecalled(step.state.index > -1);
                  setText(step.text);
                  setCaret(step.caret);
                  if (step.text === text) {
                    el.setSelectionRange(step.caret, step.caret);
                  } else {
                    placeCaret.current = step.caret;
                  }
                }
              }
              return;
            }
            if (e.key !== 'Enter') {
              return;
            }
            if (e.altKey) {
              e.preventDefault();
              canSend && send.mutate({ deliverAs: 'followUp' });
            } else if (!e.shiftKey && !isTouch()) {
              e.preventDefault();
              canSend && send.mutate({ deliverAs: 'steer' });
            }
          }}
          rows={Math.min(8, Math.max(2, text.split('\n').length))}
          placeholder={
            busy
              ? 'Enter: steer, Alt+Enter: follow-up'
              : offline
                ? 'message pi… (pi is not running; sending starts it on the host)'
                : 'message pi…'
          }
          aria-label="prompt"
          className={cn(
            'block w-full min-h-[calc(2lh+2*var(--spacing))] bg-transparent p-1 resize-y focus:outline-none',
            recalled && 'text-muted',
          )}
        />
        <div className="flex flex-row flex-wrap items-center justify-end gap-1 px-1 pb-1 text-sm">
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              attach([...(e.target.files ?? [])]);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            aria-label="attach images or files"
            title="attach images or files (or paste, or drop them here)"
            className={buttonClass}
            disabled={upload.isPending}
            onClick={() => fileInput.current?.click()}
          >
            <Paperclip size={14} className="inline" />
          </button>
          {busy && (
            <button
              type="button"
              className={dangerButtonClass}
              title="stop and take the queued prompts back into the composer (Esc in pi)"
              disabled={abort.isPending}
              onClick={() => abort.mutate()}
            >
              stop
            </button>
          )}
          {busy ? (
            <>
              <button
                type="button"
                title="delivered after the current tool calls (Enter)"
                className={buttonClass}
                disabled={!canSend}
                onClick={() => send.mutate({ deliverAs: 'steer' })}
              >
                steer
              </button>
              <button
                type="button"
                title="delivered when the agent finishes (Alt+Enter)"
                className={buttonClass}
                disabled={!canSend}
                onClick={() => send.mutate({ deliverAs: 'followUp' })}
              >
                follow-up
              </button>
            </>
          ) : (
            <button
              type="button"
              title="Enter"
              className={buttonClass}
              disabled={!canSend}
              onClick={() => send.mutate({ deliverAs: 'steer' })}
            >
              {send.isPending && offline ? 'starting pi…' : 'send'}
            </button>
          )}
        </div>
      </div>
      <StatusLine base={base} state={state} />
    </div>
  );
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
) {
  const at = usable ? completionAt(text, caret) : undefined;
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
    enabled: usable && text.startsWith('/'),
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
      (usable && /^\/(model|thinking)\b/.test(text)),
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

function CompletionList({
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

/** What the session's extensions show in pi's footer, as pi orders them (by key), in theme colors. */
// pi sends its statuses a moment after it connects: empty only counts after this long.
const STATUS_GRACE_MS = 5000;

/**
 * pi's footer statuses under the box. While pi isn't running (or has just started), the line it showed last time
 * stands in, muted, so the composer keeps its height; a session known to show none gets none.
 */
function StatusLine({
  base,
  state,
}: {
  base: string;
  state: SessionState | null;
}) {
  const hostId = /\/hosts\/([^/]+)\//.exec(base)?.[1];
  const connected = Boolean(state?.connected);
  const live = connected ? statusEntries(state?.statuses) : [];
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    setSettled(false);
    if (!connected) {
      return;
    }
    const timer = setTimeout(() => setSettled(true), STATUS_GRACE_MS);
    return () => clearTimeout(timer);
  }, [connected]);
  const liveKey = JSON.stringify(live);
  // biome-ignore lint/correctness/useExhaustiveDependencies: liveKey stands for live
  useEffect(() => {
    if (connected && (live.length > 0 || settled)) {
      rememberStatuses(localStorage, base, hostId, Object.fromEntries(live));
    }
  }, [base, hostId, connected, settled, liveKey]);
  const standIn =
    live.length === 0 && (!connected || !settled)
      ? statusEntries(rememberedStatuses(localStorage, base, hostId))
      : [];
  const entries = live.length > 0 ? live : standIn;
  if (entries.length === 0) {
    return null;
  }
  return (
    <div
      className={cn(
        'flex flex-row flex-wrap gap-x-3 px-0.5 text-xs text-muted',
        live.length === 0 && 'opacity-50',
      )}
      title={
        live.length > 0
          ? "statuses the session's extensions show (pi's footer)"
          : 'as pi showed them last: it is not running yet'
      }
    >
      {entries.map(([key, text]) => (
        <span key={key} className="whitespace-nowrap">
          <AnsiText text={text} />
        </span>
      ))}
    </div>
  );
}

/** Text with terminal colors, its pieces keyed by where they start in it. */
function AnsiText({ text }: { text: string }) {
  let at = 0;
  return parseAnsi(text).map((segment) => {
    const key = at;
    at += segment.text.length;
    return (
      <span key={key} className={segment.color && ANSI_CLASS[segment.color]}>
        {segment.text}
      </span>
    );
  });
}

const ANSI_CLASS: Record<AnsiColor, string> = {
  red: 'text-red',
  green: 'text-green',
  yellow: 'text-yellow',
  blue: 'text-blue',
  magenta: 'text-magenta',
  cyan: 'text-cyan',
  muted: 'text-muted',
};
