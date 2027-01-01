import { cn } from '@pi-aggregator/design';
import type { Ask } from '@pi-aggregator/protocol';
import { useMutation } from '@tanstack/react-query';
import { Check, Square, SquareCheck } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { answerAsk } from '#/lib/api';
import { type AskDraft, answerOf, EMPTY_DRAFT, nextOpen } from '#/lib/ask';
import { isTouch } from '#/lib/utils';
import { buttonClass, dangerButtonClass } from '../ui';
import { CompletionList, useCompletionBox } from './Completion';
import { WorkingBar } from './WorkingBar';

/** A number key right after another key is someone still typing as the question came, not an answer to it. */
const TYPING_MS = 800;

const rowClass =
  'w-full text-left px-2 py-1.5 flex flex-row gap-2.5 border-t border-muted/25';

/**
 * What the agent asks (`ask_user`), in place of the composer: one question at a time, each with its options and a box
 * for the user's own words. Nothing is sent before the last one is answered or skipped.
 */
export function AskPanel({
  base,
  ask,
  onStop,
  stopping,
}: {
  base: string;
  ask: Ask;
  onStop: () => void;
  stopping: boolean;
}) {
  const [drafts, setDrafts] = useState<AskDraft[]>(() =>
    ask.questions.map(() => EMPTY_DRAFT),
  );
  const [at, setAt] = useState(0);
  const question = ask.questions[at];
  const draft = drafts[at];
  const answer = useMutation({
    mutationFn: (all: AskDraft[]) =>
      answerAsk(
        base,
        ask.id,
        ask.questions.map((q, i) => answerOf(q, all[i])),
      ),
  });
  // Until the state without the question arrives, too.
  const disabled = answer.isPending || answer.isSuccess;

  // A changed answer is open again until it is confirmed: emptied, it must not go out as skipped.
  const change = (next: Partial<AskDraft>) => {
    const all = drafts.map((d, i) =>
      i === at ? { ...d, done: false, ...next } : d,
    );
    setDrafts(all);
    return all;
  };
  const finish = (next: Partial<AskDraft> = {}) => {
    if (disabled) {
      return;
    }
    const all = change({ ...next, done: true });
    const open = nextOpen(all, at);
    if (open === null) {
      answer.mutate(all);
    } else {
      setAt(open);
    }
  };
  const pick = (i: number) => {
    if (!question.multi) {
      finish({ picks: [i], text: '' });
    } else if (!disabled) {
      change({
        picks: draft.picks.includes(i)
          ? draft.picks.filter((p) => p !== i)
          : [...draft.picks, i],
      });
    }
  };

  const own = useRef<HTMLDivElement>(null);
  const lastKey = useRef(performance.now());
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    const typing = e.timeStamp - lastKey.current < TYPING_MS;
    lastKey.current = e.timeStamp;
    const target = e.target as HTMLElement;
    if (
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      e.repeat ||
      target.closest('input, textarea, select, [contenteditable]') ||
      // Ticking is undone as easily; a pick may send.
      (typing && !question.multi)
    ) {
      return;
    }
    const i = Number(e.key) - 1;
    if (i >= 0 && i < question.options.length) {
      e.preventDefault();
      pick(i);
    } else if (i === question.options.length) {
      e.preventDefault();
      own.current?.querySelector('textarea')?.focus();
    }
  });
  useEffect(() => {
    const listener = (e: KeyboardEvent) => onKey(e);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const mark = (i: number, on: boolean) => (
    <span
      aria-hidden="true"
      className={cn(
        'shrink-0 w-4 h-5 flex items-center justify-center',
        on ? 'text-yellow' : 'text-muted',
      )}
    >
      {question.multi ? (
        on ? (
          <SquareCheck size={16} />
        ) : (
          <Square size={16} />
        )
      ) : (
        i + 1
      )}
    </span>
  );
  const last = nextOpen(
    drafts.map((d, i) => (i === at ? { ...d, done: true } : d)),
    at,
  );

  return (
    <div className="text-sm">
      <WorkingBar busy since={ask.at} waiting="waiting for you">
        <button
          type="button"
          title="let the agent decide this one"
          className="ml-auto px-1 font-normal text-muted hover:text-fg cursor-pointer"
          disabled={disabled}
          onClick={() => finish(EMPTY_DRAFT)}
        >
          skip
        </button>
        <button
          type="button"
          title="stop the run (Esc in pi)"
          className={cn(dangerButtonClass, 'font-normal')}
          disabled={stopping}
          onClick={onStop}
        >
          stop
        </button>
      </WorkingBar>
      <section
        aria-label={question.question}
        className="mt-1 border border-yellow"
      >
        {ask.questions.length > 1 && (
          <div className="flex flex-row overflow-x-auto border-b border-muted/40">
            {ask.questions.map((q, i) => (
              <button
                // biome-ignore lint/suspicious/noArrayIndexKey: an ask's questions never change
                key={i}
                type="button"
                aria-current={i === at ? 'step' : undefined}
                className={cn(
                  'shrink-0 px-2.5 py-1.5 flex items-center gap-1 border-r border-muted/40 cursor-pointer',
                  i === at ? 'font-bold bg-fg/10' : 'text-muted hover:text-fg',
                )}
                onClick={() => setAt(i)}
              >
                {drafts[i].done && (
                  <Check size={13} aria-label="done" className="text-green" />
                )}
                {q.header}
              </button>
            ))}
          </div>
        )}
        {/* Long ones scroll: the panel sticks to the bottom, so what doesn't fit the screen could not be reached. */}
        <div className="max-h-[50dvh] overflow-y-auto">
          <div className="px-2 pt-2 pb-1.5 font-bold whitespace-pre-wrap break-words">
            {question.question}
            {question.multi && (
              <span className="font-normal text-muted"> pick any</span>
            )}
          </div>
          {question.options.map((option, i) => (
            <button
              // biome-ignore lint/suspicious/noArrayIndexKey: a question's options never change
              key={i}
              type="button"
              aria-pressed={draft.picks.includes(i)}
              disabled={disabled}
              className={cn(
                rowClass,
                'max-lg:min-h-11 cursor-pointer hover:bg-fg/10 disabled:cursor-default',
                option.description ? 'items-start' : 'items-center',
                !question.multi && draft.picks.includes(i) && 'bg-fg/10',
              )}
              onClick={() => pick(i)}
            >
              {mark(i, draft.picks.includes(i))}
              <span className="min-w-0 break-words">
                <span className="block">{option.label}</span>
                {option.description && (
                  <span className="block text-muted">{option.description}</span>
                )}
              </span>
            </button>
          ))}
        </div>
        <div
          ref={own}
          className={cn(rowClass, 'items-start focus-within:bg-fg/5')}
        >
          <span className="max-sm:pt-0.5">
            {mark(question.options.length, draft.text.trim() !== '')}
          </span>
          <OwnAnswer
            key={at}
            base={base}
            text={draft.text}
            disabled={disabled}
            // One answer or the other, unless several are asked for.
            onChange={(text) =>
              change(question.multi ? { text } : { text, picks: [] })
            }
            onEnter={() => answerOf(question, draft).length > 0 && finish()}
          />
          <button
            type="button"
            className={cn(buttonClass, 'self-end')}
            disabled={disabled || answerOf(question, draft).length === 0}
            onClick={() => finish()}
          >
            {last === null ? 'send' : 'next'}
          </button>
        </div>
      </section>
      {answer.error && <div className="text-red">{answer.error.message}</div>}
    </div>
  );
}

/** The composer's box for an answer: `@` completes files, Enter goes on, Shift+Enter (Enter on touch) is a newline. */
function OwnAnswer({
  base,
  text,
  disabled,
  onChange,
  onEnter,
}: {
  base: string;
  text: string;
  disabled: boolean;
  onChange: (text: string) => void;
  onEnter: () => void;
}) {
  const { box, setCaret, completion, accept, onKey } = useCompletionBox({
    base,
    text,
    setText: onChange,
    usable: true,
    offline: false,
    filesOnly: true,
  });
  return (
    <div className="relative flex-1 min-w-0">
      {completion.open && (
        <CompletionList completion={completion} onPick={accept} />
      )}
      <textarea
        ref={box}
        rows={1}
        value={text}
        disabled={disabled}
        placeholder="type your own answer"
        aria-label="your own answer"
        // 16px on phones: iOS zooms into smaller fields.
        className="block w-full max-h-40 bg-transparent placeholder:text-muted resize-none field-sizing-content focus:outline-none max-sm:text-base"
        onChange={(e) => {
          onChange(e.target.value);
          setCaret(e.target.selectionStart);
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || onKey(e)) {
            return;
          }
          if (e.key === 'Enter' && !e.shiftKey && !isTouch()) {
            e.preventDefault();
            onEnter();
          }
        }}
      />
    </div>
  );
}
