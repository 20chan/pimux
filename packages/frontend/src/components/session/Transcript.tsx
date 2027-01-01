import { cn } from '@pi-aggregator/design';
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { activeBranch, gapBefore, type Prompt } from '#/lib/branch';
import type { EntryRow, PiEntry, PiMessage } from '#/lib/dtos';
import { formatClock, formatDateSeconds } from '#/lib/utils';
import { EntryView, isSubagentResult, MessageView } from './EntryView';
import { GapLoader } from './GapLoader';
import { PinnedPrompt } from './PinnedPrompt';
import type { Note, SessionStream } from './useSessionStream';

/** Within this many px of the bottom, new output keeps the view pinned to the bottom. */
const STICKY_PX = 120;

// On the entry's first line, on desktop while the pane (not the window: its neighbors resize) leaves the text room.
const timeClass =
  'hidden lg:@2xl:block float-right ml-3 text-xs leading-5 tabular-nums select-none text-muted group-hover/entry:text-fg';

/** Prompts and subagent results have their time in their headers; tool results show inside their call. */
const showsTime = (entry: PiEntry) => {
  switch (entry.type) {
    case 'message':
      return (
        entry.message?.role === 'assistant' ||
        entry.message?.role === 'bashExecution' ||
        (entry.message?.role === 'custom' && entry.message.display)
      );
    case 'custom_message':
      return entry.display && !isSubagentResult(entry);
    case 'compaction':
    case 'branch_summary':
    case 'model_change':
    case 'thinking_level_change':
      return true;
    default:
      return false;
  }
};

export const entryAnchor = (entryId: string) => `entry-${entryId}`;

export function useActiveBranch(stream: SessionStream) {
  const leafId = stream.state?.leafId ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: stream mutates; version marks changes
  return useMemo(
    () => activeBranch(stream.entries, leafId),
    [stream, stream.version, leafId],
  );
}

// The page itself scrolls; the sticky composer sits at its end, so scrolling the last entry into
// view would leave it hidden behind the composer.
const scrollToEnd = () =>
  window.scrollTo({ top: document.documentElement.scrollHeight });

/** Older pages load this far before the reader reaches the top. */
const LOAD_AHEAD_PX = 1200;

/** Bottom edge of what stays on top of the transcript: the session bar, or else the site header. */
export const viewTop = () =>
  (
    document.querySelector('[data-session-bar]') ??
    document.querySelector('header')
  )?.getBoundingClientRect().bottom ?? 0;

function findAnchor() {
  const header = viewTop();
  for (const el of document.querySelectorAll<HTMLElement>('[id^="entry-"]')) {
    const rect = el.getBoundingClientRect();
    if (rect.bottom > header) {
      return { id: el.id, top: rect.top };
    }
  }
  return null;
}

export function Transcript({
  stream,
  branch,
  prompts,
}: {
  stream: SessionStream;
  branch: EntryRow[];
  prompts: Prompt[];
}) {
  const results = useMemo(() => {
    const map = new Map<string, PiMessage>();
    for (const row of branch) {
      const message = row.entry.message;
      if (message?.role === 'toolResult' && message.toolCallId) {
        map.set(message.toolCallId, message);
      }
    }
    return map;
  }, [branch]);

  // Each note after the entry that was newest when it came; one past the end of this branch goes last.
  const lastSeq = branch.at(-1)?.seq ?? 0;
  const notesAfter = new Map<number, Note[]>();
  for (const note of stream.notes) {
    const at = Math.min(note.afterSeq, lastSeq);
    notesAfter.set(at, [...(notesAfter.get(at) ?? []), note]);
  }

  const streaming = stream.streaming && (
    <div className="opacity-80">
      {/* Holds the time's place, so the first line doesn't rewrap when the reply is done. */}
      <span aria-hidden="true" className={cn(timeClass, 'invisible')}>
        00:00:00
      </span>
      <MessageView
        message={stream.streaming}
        results={results}
        tools={stream.tools}
      />
    </div>
  );
  const promptOf = useMemo(
    () => new Map(prompts.map((p) => [p.entryId, p])),
    [prompts],
  );
  const root = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const sticky = useRef(true);
  const lastTop = useRef(0);
  // Only the reader scrolling up unpins: our own scrollToEnd's event can arrive after an image
  // grew the page, and must not read as "left the end". Also run before following the end, since
  // a jump to a prompt can land in the same frame as the page growing, before its scroll event.
  const follow = () => {
    const el = document.documentElement;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < STICKY_PX) {
      sticky.current = true;
    } else if (el.scrollTop < lastTop.current) {
      sticky.current = false;
    }
    lastTop.current = el.scrollTop;
    return sticky.current;
  };
  const toEnd = () => {
    scrollToEnd();
    lastTop.current = document.documentElement.scrollTop;
  };
  // The entry at the top of the view and where it was: kept in place when messages load above it.
  const anchor = useRef<{ id: string; top: number } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new session starts pinned to the end
  useEffect(() => {
    sticky.current = true;
  }, [stream]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow and toEnd only touch refs
  useEffect(() => {
    lastTop.current = document.documentElement.scrollTop;
    const onScroll = () => {
      follow();
      anchor.current = findAnchor();
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    // Images and highlighted code grow the page after the render that added them.
    const observer = new ResizeObserver(() => follow() && toEnd());
    if (root.current) {
      observer.observe(root.current);
    }
    // It sticks over the transcript's end: when it grows (a question's panel), the end moves up with it.
    const composer = document.querySelector('[data-composer]');
    if (composer) {
      observer.observe(composer);
    }
    const nearTop = new IntersectionObserver(
      ([e]) => e?.isIntersecting && void stream.loadOlder(),
      { rootMargin: `${LOAD_AHEAD_PX}px 0px 0px 0px` },
    );
    if (top.current) {
      nearTop.observe(top.current);
    }
    return () => {
      window.removeEventListener('scroll', onScroll);
      observer.disconnect();
      nearTop.disconnect();
    };
  }, [stream]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll on every change
  useLayoutEffect(() => {
    if (follow()) {
      toEnd();
    } else if (anchor.current) {
      const moved = document
        .getElementById(anchor.current.id)
        ?.getBoundingClientRect().top;
      if (moved !== undefined) {
        window.scrollBy(0, moved - anchor.current.top);
      }
    }
    anchor.current = findAnchor();
    // A short page leaves the top in view without a scroll event to trigger the observer.
    const topEdge =
      top.current?.getBoundingClientRect().bottom ?? Number.NEGATIVE_INFINITY;
    if (stream.hasOlder && !stream.loadingOlder && topEdge > -LOAD_AHEAD_PX) {
      void stream.loadOlder();
    }
  }, [stream.version]);

  return (
    <div ref={root} className="@container min-w-0 text-sm">
      <PinnedPrompt branch={branch} prompts={prompts} />
      <div ref={top} className="text-muted text-sm text-center">
        {stream.loadingOlder ? 'loading earlier messages…' : null}
      </div>
      {branch.length === 0 && !stream.streaming && (
        <div className="text-muted py-4">
          {stream.open ? 'No messages yet.' : 'Connecting…'}
        </div>
      )}
      {runsOf(branch).map((run) => {
        const rows = run.map((i) => {
          const row = branch[i];
          return (
            <Fragment key={row.entry.id}>
              {gapBefore(branch, i) && (
                <GapLoader
                  stream={stream}
                  after={branch[i - 1].seq}
                  before={row.seq}
                />
              )}
              <div
                id={entryAnchor(row.entry.id)}
                data-seq={row.seq}
                // Anywhere on an entry: when it was written. Its own tooltips (buttons, paths) win.
                title={formatDateSeconds(row.entry.timestamp)}
                className="group/entry scroll-mt-[calc(var(--header-height)+var(--session-bar-height)+0.5rem)]"
              >
                {showsTime(row.entry) && (
                  <time dateTime={row.entry.timestamp} className={timeClass}>
                    {formatClock(row.entry.timestamp)}
                  </time>
                )}
                <EntryView
                  entry={row.entry}
                  prompt={promptOf.get(row.entry.id)}
                  results={results}
                  tools={stream.tools}
                />
              </div>
              <Notes notes={notesAfter.get(row.seq)} />
            </Fragment>
          );
        });
        if (!isSubagentResult(branch[run[0]].entry)) {
          return rows;
        }
        // The last run is still open: what pi streams now is its reply too.
        const open = run.at(-1) === branch.length - 1 && stream.streaming;
        return (
          <div
            key={branch[run[0]].entry.id}
            className="mt-4 mb-2 pl-2 border-l-2 border-cyan"
          >
            {rows}
            {open && streaming}
          </div>
        );
      })}
      {branch.length === 0 && <Notes notes={notesAfter.get(0)} />}
      {!lastRunIsSubagent(branch) && streaming}
    </div>
  );
}

/** What pi shows under the chat as a notice: an extension's message, not part of the session. */
function Notes({ notes }: { notes: Note[] | undefined }) {
  return notes?.map((n) => (
    <div
      key={n.id}
      role="status"
      className={`py-1 whitespace-pre-wrap break-words ${n.level === 'error' ? 'text-red' : n.level === 'warning' ? 'text-yellow' : 'text-muted'}`}
    >
      {n.message}
    </div>
  ));
}

/**
 * The branch as runs of row indexes: a subagent's result with the reply to it (what follows, up to the next prompt or
 * result) is one, drawn as a prompt is; every other row is its own.
 */
function runsOf(branch: EntryRow[]) {
  const runs: number[][] = [];
  let current: number[] | null = null;
  branch.forEach((row, i) => {
    if (isSubagentResult(row.entry)) {
      current = [i];
      runs.push(current);
    } else if (current && row.entry.message?.role !== 'user') {
      current.push(i);
    } else {
      current = null;
      runs.push([i]);
    }
  });
  return runs;
}

const lastRunIsSubagent = (branch: EntryRow[]) => {
  const runs = runsOf(branch);
  const last = runs.at(-1);
  return Boolean(last && isSubagentResult(branch[last[0]].entry));
};
