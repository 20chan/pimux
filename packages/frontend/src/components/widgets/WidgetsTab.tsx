import { cn } from '@pi-aggregator/design';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, Pin } from 'lucide-react';
import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react';
import type { WidgetSummary } from '#/lib/dtos';
import { formatAgo } from '#/lib/utils';
import {
  hostWidgetsQueryOptions,
  sessionWidgetsQueryOptions,
} from '../queries';
import { WidgetCard } from './WidgetCard';

/**
 * The session's widgets (its machine's global and built-in ones, and its project's) as sections, like a sidebar's:
 * each folds under its header, the open ones share the tab's height, and the line below one resizes it against the
 * next open one (a double click evens them out). What is open and the sizes are kept per session.
 */
export function WidgetsTab({
  hostId,
  base,
  canDrive,
}: {
  hostId: string;
  base: string;
  canDrive: boolean;
}) {
  const widgets = useQuery(sessionWidgetsQueryOptions(base));
  const [open, setOpen] = useStored<string[]>(`agg-widgets-open:${base}`, []);
  const [sizes, setSizes] = useStored<Record<string, number>>(
    `agg-widgets-sizes:${base}`,
    {},
  );
  const sections = useRef(new Map<string, HTMLElement>());
  if (widgets.error) {
    return (
      <p className="px-(--pane-x) py-2 text-sm text-red">
        {widgets.error.message}
      </p>
    );
  }
  if (!widgets.data) {
    return null;
  }
  if (widgets.data.length === 0) {
    return (
      <p className="px-(--pane-x) py-2 text-sm text-muted">
        No widgets yet. Ask the agent for one: it writes{' '}
        <code>.pi/widgets/&lt;name&gt;/widget.html</code> and shows it here.
      </p>
    );
  }
  const list = [...widgets.data].sort(
    (a, b) => Number(b.pinned) - Number(a.pinned),
  );
  const opened = list.filter((w) => open.includes(w.id)).map((w) => w.id);
  const toggle = (id: string) =>
    setOpen(open.includes(id) ? open.filter((o) => o !== id) : [...open, id]);
  // Sizes are flex weights; a drag first sets every open section's weight to its height in px, then moves px.
  const resize = (
    above: string,
    below: string,
    start: Record<string, number>,
    dy: number,
  ) => {
    const min = 96;
    const total = start[above] + start[below];
    const next = Math.min(total - min, Math.max(min, start[above] + dy));
    setSizes({ ...start, [above]: next, [below]: total - next });
  };
  const heights = () =>
    Object.fromEntries(
      opened.map((id) => [id, sections.current.get(id)?.clientHeight ?? 200]),
    );

  return (
    <div className="h-full flex flex-col">
      {list.map((w) => {
        const isOpen = opened.includes(w.id);
        const next = opened[opened.indexOf(w.id) + 1];
        return (
          <Fragment key={w.id}>
            <section
              ref={(node) => {
                if (node) {
                  sections.current.set(w.id, node);
                } else {
                  sections.current.delete(w.id);
                }
              }}
              className={cn(
                'flex flex-col border-b border-muted/30',
                isOpen ? 'min-h-24' : 'shrink-0',
              )}
              style={isOpen ? { flex: `${sizes[w.id] ?? 1} 1 0` } : undefined}
            >
              <button
                type="button"
                aria-expanded={isOpen}
                className={cn(
                  'h-7 shrink-0 w-full text-left px-(--pane-x) cursor-pointer flex flex-row items-center gap-1.5 text-sm',
                  isOpen ? 'bg-fg/6' : 'hover:bg-fg/4',
                )}
                onClick={() => toggle(w.id)}
              >
                {isOpen ? (
                  <ChevronDown size={13} className="shrink-0 text-muted" />
                ) : (
                  <ChevronRight size={13} className="shrink-0 text-muted" />
                )}
                <span className="truncate">{w.title ?? w.name}</span>
                {w.pinned && <Pin size={11} className="shrink-0 text-muted" />}
                <span className="ml-auto shrink-0 text-xs text-muted">
                  {w.scope}
                </span>
              </button>
              {isOpen && (
                <div className="flex-1 min-h-0">
                  <WidgetCard
                    hostId={hostId}
                    widgetId={w.id}
                    sessionBase={base}
                    canDrive={canDrive}
                    fill
                    titled={false}
                  />
                </div>
              )}
            </section>
            {isOpen && next && (
              <SectionDivider
                onStart={heights}
                onDrag={(start, dy) => resize(w.id, next, start, dy)}
                onReset={() => setSizes({})}
              />
            )}
          </Fragment>
        );
      })}
    </div>
  );
}

/** The line between two open sections: drag it to share their height differently. */
function SectionDivider({
  onStart,
  onDrag,
  onReset,
}: {
  onStart: () => Record<string, number>;
  onDrag: (start: Record<string, number>, dy: number) => void;
  onReset: () => void;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: <hr> can't be dragged
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label="resize widgets"
      className="h-1.5 -my-[3px] relative z-10 shrink-0 cursor-row-resize touch-none hover:bg-muted/40 active:bg-muted/60"
      onPointerDown={(e) => {
        if (e.button !== 0) {
          return;
        }
        e.preventDefault();
        const target = e.currentTarget;
        // Captured, so the pointer stays ours over the widgets' frames.
        target.setPointerCapture(e.pointerId);
        const startY = e.clientY;
        const start = onStart();
        document.body.style.cursor = 'row-resize';
        const move = (m: PointerEvent) => onDrag(start, m.clientY - startY);
        const up = () => {
          target.removeEventListener('pointermove', move);
          target.removeEventListener('pointerup', up);
          target.removeEventListener('pointercancel', up);
          document.body.style.cursor = '';
        };
        target.addEventListener('pointermove', move);
        target.addEventListener('pointerup', up);
        target.addEventListener('pointercancel', up);
      }}
      onDoubleClick={onReset}
    />
  );
}

/** State kept in localStorage under `key`. */
function useStored<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? '') as T;
    } catch {
      return initial;
    }
  });
  useEffect(
    () => localStorage.setItem(key, JSON.stringify(value)),
    [key, value],
  );
  return [value, setValue] as const;
}

/** Every widget of a machine, each project's with its folder. Not in a session: nothing to pin or send to. */
export function HostWidgets({
  hostId,
  canDrive,
}: {
  hostId: string;
  canDrive: boolean;
}) {
  const widgets = useQuery(hostWidgetsQueryOptions(hostId));
  return (
    <WidgetList
      hostId={hostId}
      canDrive={canDrive}
      widgets={widgets.data}
      error={widgets.error}
      empty="No widgets on this machine yet."
    />
  );
}

/** Widgets as rows; one opens below its row. */
function WidgetList({
  hostId,
  base,
  canDrive,
  widgets,
  error,
  empty,
}: {
  hostId: string;
  base?: string;
  canDrive: boolean;
  widgets: WidgetSummary[] | undefined;
  error: Error | null;
  empty: ReactNode;
}) {
  const [open, setOpen] = useState<string | null>(null);
  if (error) {
    return (
      <p className="px-(--pane-x) py-2 text-sm text-red">{error.message}</p>
    );
  }
  if (!widgets) {
    return null;
  }
  if (widgets.length === 0) {
    return <p className="px-(--pane-x) py-2 text-sm text-muted">{empty}</p>;
  }
  return (
    <ul className="text-sm">
      {[...widgets]
        .sort((a, b) => Number(b.pinned) - Number(a.pinned))
        .map((w) => (
          <li key={w.id}>
            <button
              type="button"
              aria-expanded={open === w.id}
              className={cn(
                'w-full text-left px-(--pane-x) py-1.5 cursor-pointer flex flex-row items-baseline gap-2',
                open === w.id ? 'bg-fg/6' : 'hover:bg-fg/4',
              )}
              onClick={() => setOpen(open === w.id ? null : w.id)}
            >
              <span className="truncate">{w.title ?? w.name}</span>
              {w.pinned && <Pin size={11} className="shrink-0 text-muted" />}
              <span
                className="ml-auto shrink-0 text-xs text-muted"
                title={w.folder ?? undefined}
              >
                {base || !w.folder ? w.scope : w.folder.split('/').at(-1)}
                <span className="ml-2">v{w.latest}</span>
                <span className="ml-2">{formatAgo(w.updatedAt)}</span>
              </span>
            </button>
            {open === w.id && (
              <div className="border-y border-muted/30">
                <WidgetCard
                  hostId={hostId}
                  widgetId={w.id}
                  sessionBase={base}
                  canDrive={canDrive}
                  embedded
                />
              </div>
            )}
          </li>
        ))}
    </ul>
  );
}
