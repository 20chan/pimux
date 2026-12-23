import { cn } from '@pi-aggregator/design';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Pin,
  PinOff,
} from 'lucide-react';
import { useState } from 'react';
import { pinWidget } from '#/lib/api';
import { sessionWidgetsQueryOptions, widgetQueryOptions } from '../queries';
import { WidgetFrame } from './WidgetFrame';

/** A widget with its bar: title, versions (newest followed until another is picked), pin, errors. */
export function WidgetCard({
  hostId,
  widgetId,
  sessionBase,
  canDrive,
  fill,
  page,
  embedded,
  titled = true,
}: {
  hostId: string;
  widgetId: string;
  sessionBase?: string;
  canDrive: boolean;
  fill?: boolean;
  /** It is the widget's own page: no button to open it there. */
  page?: boolean;
  /** Part of a list or pane (no box of its own); `fill` is too. */
  embedded?: boolean;
  /** False under a header that already names it (a section of the widgets tab). */
  titled?: boolean;
}) {
  const queryClient = useQueryClient();
  const detail = useQuery(widgetQueryOptions(hostId, widgetId));
  const listed = useQuery({
    ...sessionWidgetsQueryOptions(sessionBase ?? ''),
    enabled: Boolean(sessionBase),
  });
  const [picked, setPicked] = useState<number | 'newest'>('newest');
  const [errors, setErrors] = useState<string[]>([]);
  const pinned = listed.data?.find((w) => w.id === widgetId)?.pinned ?? false;
  const pin = useMutation({
    mutationFn: () => pinWidget(sessionBase as string, widgetId, !pinned),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ['widgets', 'session'] }),
  });

  const widget = detail.data;
  if (!widget) {
    return (
      <div className="p-2 text-sm text-muted">
        {detail.error ? detail.error.message : 'loading widget…'}
      </div>
    );
  }
  const version = picked === 'newest' ? widget.latest : picked;
  const step = (by: number) => {
    const next = version + by;
    setPicked(next >= widget.latest ? 'newest' : Math.max(1, next));
    setErrors([]);
  };
  const button =
    'size-6 flex items-center justify-center cursor-pointer text-muted hover:text-fg disabled:opacity-30 disabled:cursor-default';

  return (
    // Boxed only in the transcript; a pane, the widgets list or the widget's page shows it edge to edge.
    <div
      className={cn(
        fill ? 'flex flex-col h-full' : !embedded && 'border border-muted/40',
      )}
    >
      <div
        className={cn(
          'h-7 shrink-0 flex flex-row items-center gap-1 text-xs border-b border-muted/30',
          fill || embedded ? 'px-(--pane-x)' : 'px-2',
        )}
      >
        {titled && (
          <>
            <span
              className="font-bold truncate"
              title={widget.description ?? undefined}
            >
              {widget.title ?? widget.name}
            </span>
            <span className="text-muted shrink-0">· {widget.scope}</span>
          </>
        )}
        {widget.people.length > 0 && (
          <span
            className="text-muted shrink-0"
            title={[...new Set(widget.people.map((p) => p.name))].join(', ')}
          >
            {titled && '· '}
            {new Set(widget.people.map((p) => p.person)).size} open
          </span>
        )}
        {errors.length > 0 && (
          <span
            className="text-red shrink-0"
            title={errors.slice(-10).join('\n')}
          >
            · {errors.length} {errors.length === 1 ? 'error' : 'errors'}
          </span>
        )}
        <span className="ml-auto flex flex-row items-center shrink-0">
          <button
            type="button"
            aria-label="older version"
            className={button}
            disabled={version <= 1}
            onClick={() => step(-1)}
          >
            <ChevronLeft size={14} />
          </button>
          <span className="text-muted tabular-nums">
            v{version}
            {version !== widget.latest && `/${widget.latest}`}
          </span>
          <button
            type="button"
            aria-label="newer version"
            className={button}
            disabled={version >= widget.latest}
            onClick={() => step(1)}
          >
            <ChevronRight size={14} />
          </button>
          {sessionBase && !page && (
            <Link
              to="/s/$hostId/$sessionId/w/$widgetId"
              params={{
                hostId,
                sessionId: sessionBase.split('/').at(-1) as string,
                widgetId,
              }}
              aria-label="open on a page of its own"
              title="open on a page of its own (wide)"
              className={button}
            >
              <Maximize2 size={12} />
            </Link>
          )}
          {sessionBase && canDrive && (
            <button
              type="button"
              aria-label={
                pinned ? 'unpin from this session' : 'pin to this session'
              }
              title={
                pinned
                  ? 'unpin from this session'
                  : 'pin as a tab of this session'
              }
              className={button}
              disabled={pin.isPending}
              onClick={() => pin.mutate()}
            >
              {pinned ? <PinOff size={13} /> : <Pin size={13} />}
            </button>
          )}
        </span>
      </div>
      <div className={cn(fill && 'flex-1 min-h-0')}>
        <WidgetFrame
          key={version}
          hostId={hostId}
          widget={widget}
          version={version}
          sessionBase={sessionBase}
          canDrive={canDrive}
          fill={fill}
          onError={(text) =>
            setErrors((prev) => (prev.includes(text) ? prev : [...prev, text]))
          }
        />
      </div>
    </div>
  );
}
