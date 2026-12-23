import { Box } from '@pi-aggregator/design/components';
import { Page } from '@pi-aggregator/design/layouts';
import { useMutation, useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { meQueryOptions } from '#/components/queries';
import { IdleBox } from '#/components/settings/IdleBox';
import { NotificationsBox } from '#/components/settings/NotificationsBox';
import { PasswordBox } from '#/components/settings/PasswordBox';
import { StorageBox } from '#/components/settings/StorageBox';
import { WidgetsBox } from '#/components/settings/WidgetsBox';
import { buttonClass } from '#/components/ui';
import { logout } from '#/lib/api';

export const Route = createFileRoute('/settings')({
  component: RouteComponent,
});

function RouteComponent() {
  const me = useSuspenseQuery(meQueryOptions).data;
  const signOut = useMutation({
    mutationFn: logout,
    onSuccess: () => {
      location.href = '/';
    },
  });

  return (
    <Page className="space-y-(--layout-gap) max-w-3xl">
      <Box>
        <Box.Header title="account" uppercase />
        <div>
          {me.name} <span className="text-muted">{me.email}</span>{' '}
          <span className="text-muted">· {me.role}</span>
        </div>
        <button
          type="button"
          className={`${buttonClass} mt-2`}
          onClick={() => signOut.mutate()}
        >
          log out
        </button>
      </Box>
      {me.password && <PasswordBox />}
      <NotificationsBox />
      <IdleBox limits={me.idle} />
      <WidgetsBox />
      <StorageBox />
    </Page>
  );
}
