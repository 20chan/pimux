import { cn } from '@pi-aggregator/design';
import { useQuery } from '@tanstack/react-query';
import { Pin } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import type { WidgetSummary } from '#/lib/dtos';
import { formatAgo } from '#/lib/utils';
import {
  hostWidgetsQueryOptions,
  sessionWidgetsQueryOptions,
} from '../queries';
import { WidgetCard } from './WidgetCard';

/** The session's widgets: its machine's global ones and its project's. */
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
  return (
    <WidgetList
      hostId={hostId}
      base={base}
      canDrive={canDrive}
      widgets={widgets.data}
      error={widgets.error}
      empty={
        <>
          No widgets yet. Ask the agent for one: it writes{' '}
          <code>.pi/widgets/&lt;name&gt;/widget.html</code> and shows it here.
        </>
      }
    />
  );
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
                {base || !w.folder ? w.scope : w.folder.split('/').at(-1)} · v
                {w.latest} · {formatAgo(w.updatedAt)}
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
