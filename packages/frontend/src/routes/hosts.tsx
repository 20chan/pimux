import { Page } from '@pi-aggregator/design/layouts';
import { useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { HostList, PairingCard } from '#/components/hosts';
import { hostsQueryOptions } from '#/components/queries';
import { useHostEvents } from '#/components/sessions';

export const Route = createFileRoute('/hosts')({
  component: RouteComponent,
  loader: ({ context }) =>
    context.queryClient.ensureQueryData(hostsQueryOptions),
});

function RouteComponent() {
  const { data: hosts } = useSuspenseQuery(hostsQueryOptions);
  useHostEvents();

  return (
    <Page className="space-y-(--layout-gap) max-w-4xl">
      <PairingCard />
      <HostList hosts={hosts} />
    </Page>
  );
}
