import type { QueuedPrompt } from '@pi-aggregator/protocol';
import { useMutation } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Pencil, SendHorizontal, X } from 'lucide-react';
import { useState } from 'react';
import { queueOp } from '#/lib/api';
import { buttonClass } from '../ui';

const iconButton =
  'p-0.5 cursor-pointer text-muted hover:text-fg disabled:opacity-40 disabled:cursor-default';

function FollowUpRow({
  base,
  item,
  first,
  last,
}: {
  base: string;
  item: QueuedPrompt & { id: string };
  first: boolean;
  last: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const op = useMutation({
    mutationFn: ({
      name,
      text,
    }: {
      name: Parameters<typeof queueOp>[2];
      text?: string;
    }) => queueOp(base, item.id, name, text),
    onSuccess: () => setDraft(null),
  });

  if (draft !== null) {
    return (
      <li className="py-1 space-y-1">
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={Math.min(8, Math.max(2, draft.split('\n').length))}
          aria-label="queued follow-up"
          // biome-ignore lint/a11y/noAutofocus: opened by an explicit click on edit
          autoFocus
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setDraft(null);
            } else if (
              e.key === 'Enter' &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              op.mutate({ name: 'edit', text: draft });
            }
          }}
          className="w-full bg-transparent border border-muted/60 p-1 resize-none text-fg focus:outline-none focus:border-fg"
        />
        <div className="flex flex-row gap-1 justify-end">
          <button
            type="button"
            className={buttonClass}
            onClick={() => setDraft(null)}
          >
            cancel
          </button>
          <button
            type="button"
            className={buttonClass}
            disabled={op.isPending}
            onClick={() => op.mutate({ name: 'edit', text: draft })}
          >
            save
          </button>
        </div>
        {op.error && <div className="text-red">{op.error.message}</div>}
      </li>
    );
  }
  return (
    <li className="flex flex-row items-start gap-1 py-0.5 border-b border-muted/30">
      <span className="flex-1 min-w-0 line-clamp-2 break-words text-fg">
        <span className="text-muted">Follow-up: </span>
        {item.text}
        {item.images ? (
          <span className="text-muted"> [+{item.images} image]</span>
        ) : null}
      </span>
      <button
        type="button"
        aria-label="edit"
        title="edit"
        className={iconButton}
        onClick={() => setDraft(item.text)}
      >
        <Pencil size={14} />
      </button>
      <button
        type="button"
        aria-label="move up"
        title="move up"
        className={iconButton}
        disabled={first || op.isPending}
        onClick={() => op.mutate({ name: 'up' })}
      >
        <ArrowUp size={14} />
      </button>
      <button
        type="button"
        aria-label="move down"
        title="move down"
        className={iconButton}
        disabled={last || op.isPending}
        onClick={() => op.mutate({ name: 'down' })}
      >
        <ArrowDown size={14} />
      </button>
      <button
        type="button"
        aria-label="send now"
        title="send now (steer into the running turn)"
        className={iconButton}
        disabled={op.isPending}
        onClick={() => op.mutate({ name: 'steer' })}
      >
        <SendHorizontal size={14} />
      </button>
      <button
        type="button"
        aria-label="remove"
        title="remove"
        className={iconButton}
        disabled={op.isPending}
        onClick={() => op.mutate({ name: 'remove' })}
      >
        <X size={14} />
      </button>
      {op.error && <span className="text-red w-full">{op.error.message}</span>}
    </li>
  );
}

export interface QueueListProps {
  base: string;
  queue: QueuedPrompt[];
  paused: boolean;
  /** Takes everything back into the composer. */
  onRestore: () => void;
  restoring: boolean;
}

/** pi's queue for this session: steering (read-only, delivered at the next tool boundary) and follow-ups. */
export function QueueList({
  base,
  queue,
  paused,
  onRestore,
  restoring,
}: QueueListProps) {
  const resume = useMutation({
    mutationFn: () => queueOp(base, 'all', 'resume'),
  });
  if (queue.length === 0) {
    return null;
  }
  const managed = queue.filter((q): q is QueuedPrompt & { id: string } =>
    Boolean(q.id),
  );
  // Follow-ups without an id are in pi's own queue: another extension's, or a pi whose plugin predates this.
  const fixed = queue.filter((q) => !q.id);

  return (
    <div className="text-sm text-muted min-w-0">
      {fixed.map((q, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: queued texts can repeat
        <div key={i} className="truncate">
          {q.mode === 'steer' ? 'Steering' : 'Follow-up'}: {q.text}
        </div>
      ))}
      <ul className="max-h-[30dvh] overflow-y-auto">
        {managed.map((item, i) => (
          <FollowUpRow
            key={item.id}
            base={base}
            item={item}
            first={i === 0}
            last={i === managed.length - 1}
          />
        ))}
      </ul>
      <div className="flex flex-row flex-wrap gap-x-3">
        {paused && (
          <span>
            paused after stop,{' '}
            <button
              type="button"
              className="underline cursor-pointer"
              disabled={resume.isPending}
              onClick={() => resume.mutate()}
            >
              resume
            </button>
          </span>
        )}
        <button
          type="button"
          className="underline cursor-pointer"
          disabled={restoring}
          onClick={onRestore}
        >
          ↳ edit all queued messages
        </button>
        {fixed.some((q) => q.mode === 'followUp') && (
          <span>(/reload pi to manage follow-ups here)</span>
        )}
      </div>
      {resume.error && <div className="text-red">{resume.error.message}</div>}
    </div>
  );
}
