import { cn } from '@pi-aggregator/design';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import type { SessionRow } from '#/lib/sessionRows';
import { buildRows } from '#/lib/sessionRows';
import { shortAgo } from '#/lib/utils';
import { FoldSections, useStored } from '../FoldSections';
import { hostsQueryOptions, sessionsQueryOptions } from '../queries';
import { StatusDot } from '../StatusDot';

// The all-sessions table uses the same row height (SessionTable ROW), so both lists read alike.
const ROW = 'h-7.5';

const contains = (row: SessionRow, id: string | undefined): boolean =>
  row.subRows.some((c) => c.id === id || contains(c, id));

function Item({
  row,
  depth,
  parentHostId,
  current,
  open,
  toggle,
}: {
  row: SessionRow;
  depth: number;
  /** A child on another machine (started there by this session's agent) says which. */
  parentHostId?: string;
  current: string | undefined;
  open: Set<string>;
  toggle: (id: string) => void;
}) {
  const on = row.id === current;
  // Subagents start folded; the one being viewed unfolds its parents.
  const expanded = open.has(row.id) || contains(row, current);
  return (
    <>
      <div
        className={cn(
          ROW,
          'flex items-center text-sm',
          on
            ? 'bg-fg/6 shadow-[inset_2px_0_0_var(--color-muted)] text-fg'
            : 'text-fg/80 hover:bg-fg/4',
        )}
        style={{ paddingLeft: `calc(var(--pane-x) + ${depth * 1.25}rem)` }}
      >
        {row.subRows.length > 0 ? (
          <button
            type="button"
            aria-label={expanded ? 'fold subagents' : 'unfold subagents'}
            aria-expanded={expanded}
            className="w-4 h-full shrink-0 flex items-center text-muted hover:text-fg cursor-pointer"
            onClick={() => toggle(row.id)}
          >
            {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </button>
        ) : (
          <span className="w-4 shrink-0" />
        )}
        <Link
          to="/s/$hostId/$sessionId"
          params={{ hostId: row.hostId, sessionId: row.id }}
          className="h-full flex-1 min-w-0 flex items-center gap-2.5 pr-(--pane-x)"
        >
          <StatusDot status={row.status} quiet />
          <span
            className={cn('flex-1 truncate', depth > 0 && !on && 'text-muted')}
          >
            {parentHostId && parentHostId !== row.hostId && (
              <span className="text-muted">{row.hostName}: </span>
            )}
            {row.label}
          </span>
          <span
            className={cn(
              'text-xs',
              row.status === 'needs input' ? 'text-red' : 'text-muted',
            )}
          >
            {row.status === 'needs input'
              ? 'input'
              : shortAgo(row.lastActiveAt)}
          </span>
        </Link>
      </div>
      {expanded &&
        row.subRows.map((child) => (
          <Item
            key={child.id}
            row={child}
            depth={depth + 1}
            parentHostId={row.hostId}
            current={current}
            open={open}
            toggle={toggle}
          />
        ))}
    </>
  );
}

/** Mirrored sessions by machine, newest first, each machine a fold section; the full table is the "all sessions" page. */
export function SessionNav() {
  const sessions = useQuery(sessionsQueryOptions).data ?? [];
  const hosts = useQuery(hostsQueryOptions).data ?? [];
  const params = useParams({ strict: false }) as { sessionId?: string };
  const [open, setOpen] = useState(() => new Set<string>());
  // Machines start open; the folded ones are kept in this browser.
  const [folded, setFolded] = useStored<string[]>('agg-nav-folded-hosts', []);
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  const rows = buildRows(hosts, sessions, new Map()).sort((a, b) =>
    b.lastActiveAt.localeCompare(a.lastActiveAt),
  );
  const groups = hosts
    .filter((h) => !h.revokedAt)
    .map((h) => ({ host: h, rows: rows.filter((r) => r.hostId === h.id) }))
    .filter((g) => g.rows.length > 0);

  if (groups.length === 0) {
    return (
      <p className="px-(--pane-x) py-2 text-sm text-muted">No sessions yet.</p>
    );
  }
  return (
    <FoldSections
      sizesKey="agg-nav-sizes"
      label="resize machines"
      plain
      isOpen={(id) => !folded.includes(id)}
      toggle={(id) =>
        setFolded(
          folded.includes(id)
            ? folded.filter((f) => f !== id)
            : [...folded, id],
        )
      }
      sections={groups.map(({ host, rows }) => ({
        id: host.id,
        header: (
          <>
            <span className="truncate">{host.name}</span>
            {!host.online && (
              <span className="shrink-0 text-xs text-muted">offline</span>
            )}
            <span className="ml-auto shrink-0 text-xs text-muted tabular-nums">
              {rows.length}
            </span>
          </>
        ),
        body: (
          <div className="py-0.5">
            {rows.map((row) => (
              <Item
                key={row.id}
                row={row}
                depth={0}
                current={params.sessionId}
                open={open}
                toggle={toggle}
              />
            ))}
          </div>
        ),
      }))}
    />
  );
}
