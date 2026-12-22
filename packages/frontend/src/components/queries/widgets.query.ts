import { queryOptions } from '@tanstack/react-query';
import { fetchSessionWidgets, fetchWidget } from '#/lib/api';

// Both under ['widgets']: a host event about any widget refetches them (useHostEvents).
export const sessionWidgetsQueryOptions = (base: string) =>
  queryOptions({
    queryKey: ['widgets', 'session', base],
    queryFn: () => fetchSessionWidgets(base),
  });

export const widgetQueryOptions = (hostId: string, id: string) =>
  queryOptions({
    queryKey: ['widgets', hostId, id],
    queryFn: () => fetchWidget(hostId, id),
  });
