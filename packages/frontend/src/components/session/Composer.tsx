import { cn } from '@pi-aggregator/design';
import { MAYBE_OPEN } from '@pi-aggregator/protocol';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileText, Paperclip, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { type AnsiColor, parseAnsi } from '#/lib/ansi';
import {
  abortSession,
  compactSession,
  type DeliverAs,
  dropUpload,
  reloadSession,
  renameSession,
  restoreQueue,
  sendPrompt,
  setModel,
  uploadArtifact,
} from '#/lib/api';
import { caretTop } from '#/lib/caret';
import { slashAction } from '#/lib/completion';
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
import { isTouch } from '#/lib/utils';
import { buttonClass, dangerButtonClass } from '../ui';
import { AskPanel } from './AskPanel';
import { CompletionList, useCompletionBox } from './Completion';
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
  // Up/Down through the history, as pi's editor: any edit ends it.
  const browsing = useRef<Browsing>(NOT_BROWSING);
  // A prompt brought back from the history shows muted until it is touched (typed in, sent, or left).
  const [recalled, setRecalled] = useState(false);
  // The text of the prompt on its way, put back if it fails.
  const sent = useRef('');
  const busy = state?.live?.busy ?? false;
  const queue = state?.live?.queue ?? [];
  const offline = !state?.connected;
  const usable = access !== 'read' && !state?.readOnly;
  const { box, setCaret, placeCaret, completion, accept, onKey } =
    useCompletionBox({ base, text, setText, usable, offline });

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

  const queueList = (
    <QueueList
      base={base}
      queue={queue}
      paused={Boolean(state?.live?.queuePaused)}
      onRestore={() => restore.mutate()}
      restoring={restore.isPending}
    />
  );

  // In place of the box: a prompt now would wait behind the question. What was being typed is back after it.
  const ask = state?.live?.ask;
  if (ask) {
    return (
      <div className="pb-1 space-y-1">
        {queueList}
        {error && <div className="text-red text-sm">{error.message}</div>}
        <AskPanel
          key={ask.id}
          base={base}
          ask={ask}
          onStop={() => abort.mutate()}
          stopping={abort.isPending}
        />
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
      {queueList}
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
            if (onKey(e)) {
              return;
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
