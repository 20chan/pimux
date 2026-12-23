import { Box } from '@pi-aggregator/design/components';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { setWidgetEnabled } from '#/lib/api';
import type { HostSummary } from '#/lib/dtos';
import { hostsQueryOptions, hostWidgetsQueryOptions } from '../queries';

/** The global and built-in widgets of each of your machines, each on or off for all its sessions. */
export function WidgetsBox() {
  const hosts = (useQuery(hostsQueryOptions).data ?? []).filter(
    (h) => h.access === 'owner' && !h.revokedAt,
  );
  return (
    <Box>
      <Box.Header title="widgets" uppercase />
      <p className="text-muted text-sm mb-2">
        Widgets every session of a machine lists: its global ones (
        <code>~/.pi/agent/widgets</code>) and pimux&apos;s built-in ones. Turned
        off, a widget is left out of every session there. Project widgets come
        and go with their folder.
      </p>
      {hosts.length === 0 && (
        <p className="text-muted text-sm">No machines yet.</p>
      )}
      {hosts.map((h) => (
        <HostWidgetSwitches key={h.id} host={h} />
      ))}
    </Box>
  );
}

function HostWidgetSwitches({ host }: { host: HostSummary }) {
  const queryClient = useQueryClient();
  const widgets = useQuery(hostWidgetsQueryOptions(host.id));
  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      setWidgetEnabled(host.id, id, enabled),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['widgets'] }),
  });
  const shared = (widgets.data ?? []).filter((w) => w.scope !== 'project');
  return (
    <div className="mb-3 last:mb-0">
      <div className="text-sm font-bold">{host.name}</div>
      {widgets.error && (
        <p className="text-red text-sm">{widgets.error.message}</p>
      )}
      {widgets.data && shared.length === 0 && (
        <p className="text-muted text-sm">No global or built-in widgets.</p>
      )}
      <ul className="text-sm">
        {shared.map((w) => (
          <li key={w.id}>
            <label className="flex flex-row items-center gap-2 py-0.5 cursor-pointer">
              <input
                type="checkbox"
                checked={
                  toggle.isPending && toggle.variables?.id === w.id
                    ? toggle.variables.enabled
                    : w.enabled
                }
                disabled={toggle.isPending}
                onChange={(e) =>
                  toggle.mutate({ id: w.id, enabled: e.target.checked })
                }
              />
              <span>{w.title ?? w.name}</span>
              <span className="text-muted text-xs">{w.scope}</span>
              {w.description && (
                <span className="text-muted text-xs truncate">
                  · {w.description}
                </span>
              )}
            </label>
          </li>
        ))}
      </ul>
      {toggle.error && (
        <p className="text-red text-sm">{toggle.error.message}</p>
      )}
    </div>
  );
}
