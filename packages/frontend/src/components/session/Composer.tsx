import { cn } from '@pi-aggregator/design';
import { MAYBE_OPEN } from '@pi-aggregator/protocol';
import { useMutation } from '@tanstack/react-query';
import { FileText, Paperclip, X } from 'lucide-react';
import { useRef, useState } from 'react';
import {
  abortSession,
  type DeliverAs,
  restoreQueue,
  sendPrompt,
  uploadArtifact,
} from '#/lib/api';
import { takeDraft } from '#/lib/drafts';
import type { Access, SessionState } from '#/lib/dtos';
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
}

const isTouch = () => window.matchMedia('(pointer: coarse)').matches;

/**
 * pi's editor on the web: Enter sends (steers while the agent works), Alt+Enter queues a follow-up,
 * Shift+Enter is a newline. On touch screens Enter is a newline; use the buttons.
 * Prompts go into pi's own queue, so the terminal shows them too and vice versa.
 * A prompt to an offline session starts pi on it again through the host daemon (server side).
 */
export function Composer({ base, state, access }: ComposerProps) {
  const [text, setText] = useState(() => takeDraft(base));
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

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
    }) =>
      sendPrompt(base, {
        text,
        artifactIds: attachments.map((a) => a.id),
        deliverAs,
        force,
      }),
    onSuccess: () => {
      setText('');
      for (const a of attachments) {
        if (a.url) {
          URL.revokeObjectURL(a.url);
        }
      }
      setAttachments([]);
    },
  });
  const upload = useMutation({
    mutationFn: async (files: File[]) => {
      for (const file of files) {
        const { id } = await uploadArtifact(base, file);
        setAttachments((list) => [
          ...list,
          {
            id,
            url: file.type.startsWith('image/')
              ? URL.createObjectURL(file)
              : null,
            name: file.name || 'file',
          },
        ]);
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
        'py-2 space-y-1',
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
                onClick={() =>
                  setAttachments((list) => list.filter((x) => x.id !== a.id))
                }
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
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onPaste={(e) => {
          const files = [...e.clipboardData.files];
          if (files.length > 0) {
            e.preventDefault();
            attach(files);
          }
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) {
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
            ? 'Enter: steer · Alt+Enter: follow-up'
            : offline
              ? 'message pi… (pi is not running; sending starts it on the host)'
              : 'message pi…'
        }
        aria-label="prompt"
        className="w-full bg-transparent border border-muted/60 p-1 resize-none focus:outline-none focus:border-fg"
      />
      <div className="flex flex-row flex-wrap items-center gap-1">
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
          <Paperclip size={18} className="inline" />
        </button>
        <span className="flex-1" />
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
    </div>
  );
}
