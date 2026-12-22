import { cn } from '@pi-aggregator/design';
import { useQuery } from '@tanstack/react-query';
import { Pin } from 'lucide-react';
import { useState } from 'react';
import { formatAgo } from '#/lib/utils';
import { sessionWidgetsQueryOptions } from '../queries';
import { WidgetCard } from './WidgetCard';

/** The session's widgets: its machine's global ones and its project's; one opens below its row. */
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
  const [open, setOpen] = useState<string | null>(null);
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
  return (
    <ul className="text-sm">
      {[...widgets.data]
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
              <span className="ml-auto shrink-0 text-xs text-muted">
                {w.scope} · v{w.latest} · {formatAgo(w.updatedAt)}
              </span>
            </button>
            {open === w.id && (
              <div className="px-(--pane-x) pb-2">
                <WidgetCard
                  hostId={hostId}
                  widgetId={w.id}
                  sessionBase={base}
                  canDrive={canDrive}
                />
              </div>
            )}
          </li>
        ))}
    </ul>
  );
}
