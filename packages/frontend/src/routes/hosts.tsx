import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useEffect, useSyncExternalStore } from 'react';
import {
  HostDrawer,
  HostInspector,
  HostTable,
  PairingCard,
  PairingCommand,
  SETUP_GUIDE,
  usePairingCode,
} from '#/components/hosts';
import { PaneDivider, usePaneWidth } from '#/components/PaneDivider';
import { hostsQueryOptions, sessionsQueryOptions } from '#/components/queries';
import { useHostEvents } from '#/components/sessions';

export const Route = createFileRoute('/hosts')({
  component: RouteComponent,
  validateSearch: (search: Record<string, unknown>): { host?: string } =>
    typeof search.host === 'string' ? { host: search.host } : {},
  loader: ({ context }) =>
    context.queryClient.ensureQueryData(hostsQueryOptions),
});

// Wide enough for the details beside the list (xl), as on the sessions page.
const WIDE = matchMedia('(min-width: 80rem)');
const subscribeWide = (onChange: () => void) => {
  WIDE.addEventListener('change', onChange);
  return () => WIDE.removeEventListener('change', onChange);
};

function RouteComponent() {
  const { data: hosts } = useSuspenseQuery(hostsQueryOptions);
  const sessions = useQuery(sessionsQueryOptions).data ?? [];
  const { host: selectedId } = Route.useSearch();
  const navigate = useNavigate();
  useHostEvents();
  const pairing = usePairingCode();
  const [width, setWidth, resetWidth] = usePaneWidth('inspector', 340);
  const selected = hosts.find((h) => h.id === selectedId);
  const wide = useSyncExternalStore(subscribeWide, () => WIDE.matches);
  // Where the details pane is always there (xl), the first machine opens; on phones the list comes first.
  useEffect(() => {
    if (wide && !selected && hosts[0]) {
      void navigate({
        to: '/hosts',
        search: { host: hosts[0].id },
        replace: true,
      });
    }
  }, [wide, selected, hosts, navigate]);
  const sessionsOf = (hostId: string) =>
    sessions.filter((s) => s.hostId === hostId && !s.parentSessionId).length;
  const online = hosts.filter((h) => h.online).length;
  const close = () => void navigate({ to: '/hosts', search: {} });

  return (
    <>
      {/* Laid out like a session: the machines in the middle, the selected one's details where the inspector goes. */}
      <div
        style={{ '--inspector-width': `${width}px` } as React.CSSProperties}
        className="xl:grid xl:grid-cols-[minmax(0,1fr)_auto_var(--inspector-width)]"
      >
        <div className="min-w-0 px-(--pane-x) pb-(--layout-padding)">
          <div className="sticky top-(--header-height) z-30 h-(--session-bar-height) bg-bg border-b border-muted/40 flex flex-row items-center gap-2">
            <div className="flex-1 min-w-0">
              <div className="font-bold">machines</div>
              <div className="text-xs text-muted">
                {online} of {hosts.length} online,{' '}
                <a
                  href={SETUP_GUIDE}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="underline hover:text-fg"
                >
                  setup guide
                </a>
              </div>
            </div>
            <PairingCard pairing={pairing} />
          </div>
          {pairing.active && pairing.create.data && (
            <PairingCommand code={pairing.create.data.code} />
          )}
          <div className="pt-1">
            <HostTable
              hosts={hosts}
              sessionsOf={sessionsOf}
              selected={selectedId}
            />
          </div>
        </div>
        <PaneDivider
          label="resize details"
          width={width}
          onResize={setWidth}
          onReset={resetWidth}
          invert
          className="max-xl:hidden"
        />
        <aside className="max-xl:hidden">
          <div className="sticky top-(--header-height) h-[calc(100dvh-var(--header-height))]">
            {selected ? (
              <HostInspector
                key={selected.id}
                host={selected}
                sessions={sessionsOf(selected.id)}
              />
            ) : (
              <p className="h-9 flex items-center px-(--pane-x) text-sm text-muted">
                select a machine
              </p>
            )}
          </div>
        </aside>
      </div>
      {selected && !wide && (
        <HostDrawer
          key={selected.id}
          host={selected}
          sessions={sessionsOf(selected.id)}
          onClose={close}
        />
      )}
    </>
  );
}
