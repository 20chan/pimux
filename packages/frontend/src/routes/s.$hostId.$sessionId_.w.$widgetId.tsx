import { useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { ChevronLeft } from 'lucide-react';
import { sessionQueryOptions } from '#/components/queries';
import { WidgetCard } from '#/components/widgets';
import { sessionPath } from '#/lib/api';
import { sessionLabel } from '#/lib/utils';

/** One widget of a session on a page of its own, as wide as the window: for widgets a pane is too narrow for. */
export const Route = createFileRoute('/s/$hostId/$sessionId_/w/$widgetId')({
  component: RouteComponent,
  loader: ({ context, params }) =>
    context.queryClient.ensureQueryData(
      sessionQueryOptions(params.hostId, params.sessionId),
    ),
});

function RouteComponent() {
  const { hostId, sessionId, widgetId } = Route.useParams();
  const { data: summary } = useSuspenseQuery(
    sessionQueryOptions(hostId, sessionId),
  );
  return (
    <div className="h-[calc(100dvh-var(--header-height))] flex flex-col px-(--pane-x) pb-2">
      <Link
        to="/s/$hostId/$sessionId"
        params={{ hostId, sessionId }}
        className="h-9 shrink-0 flex flex-row items-center gap-1 text-sm text-muted hover:text-fg w-fit"
      >
        <ChevronLeft size={15} />
        <span className="truncate">{sessionLabel(summary)}</span>
      </Link>
      <div className="flex-1 min-h-0">
        <WidgetCard
          hostId={hostId}
          widgetId={widgetId}
          sessionBase={sessionPath(hostId, sessionId)}
          canDrive={summary.access !== 'read'}
          fill
          page
        />
      </div>
    </div>
  );
}
