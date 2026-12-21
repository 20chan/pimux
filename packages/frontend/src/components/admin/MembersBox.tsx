import { Box } from '@pi-aggregator/design/components';
import {
  useMutation,
  useQueryClient,
  useSuspenseQuery,
} from '@tanstack/react-query';
import { useState } from 'react';
import { setUserDisabled, setUserPassword, setUserRole } from '#/lib/api';
import type { AdminUser, Role } from '#/lib/dtos';
import { formatBytes } from '#/lib/utils';
import { usersQueryOptions } from '../queries';
import { buttonClass, dangerButtonClass, inputClass } from '../ui';

export function MembersBox() {
  const users = useSuspenseQuery(usersQueryOptions).data;
  return (
    <Box>
      <Box.Header title="members" uppercase />
      <ul>
        {users.map((user) => (
          <MemberRow key={user.id} user={user} />
        ))}
      </ul>
    </Box>
  );
}

const SOURCE = { env: 'AUTH_USERNAME', claim: 'from OAuth claim' };

function MemberRow({ user }: { user: AdminUser }) {
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries(usersQueryOptions);
  const [password, setPassword] = useState<string | null>(null);
  const role = useMutation({
    mutationFn: (next: Role) => setUserRole(user.id, next),
    onSettled: invalidate,
  });
  const disable = useMutation({
    mutationFn: (disabled: boolean) => setUserDisabled(user.id, disabled),
    onSettled: invalidate,
  });
  const reset = useMutation({
    mutationFn: (next: string) => setUserPassword(user.id, next),
    onSuccess: () => setPassword(null),
  });
  const locked = user.self || user.roleSource !== null;
  const error = role.error ?? disable.error ?? reset.error;

  return (
    <li className="py-1.5 flex flex-row flex-wrap items-center gap-x-2 gap-y-1">
      <span className={user.disabled ? 'line-through text-muted' : 'font-bold'}>
        {user.name}
      </span>
      <span className="text-sm text-muted flex-1 whitespace-nowrap">
        {[
          user.email || null,
          user.kind,
          user.self ? 'you' : null,
          user.disabled ? 'disabled' : null,
          formatBytes(user.bytes),
        ]
          .filter(Boolean)
          .join(' · ')}
      </span>
      {locked ? (
        <span className="text-sm">
          {user.role}
          {user.roleSource && (
            <span className="text-muted"> ({SOURCE[user.roleSource]})</span>
          )}
        </span>
      ) : (
        <select
          aria-label={`role of ${user.name}`}
          className={inputClass}
          value={user.role}
          disabled={role.isPending}
          onChange={(e) => role.mutate(e.target.value as Role)}
        >
          <option value="member">member</option>
          <option value="admin">admin</option>
        </select>
      )}
      {!user.self && user.roleSource !== 'env' && (
        <span className="flex flex-row flex-wrap gap-1">
          {user.kind === 'password' && password === null && (
            <button
              type="button"
              className={buttonClass}
              onClick={() => setPassword('')}
            >
              set password
            </button>
          )}
          <button
            type="button"
            className={user.disabled ? buttonClass : dangerButtonClass}
            disabled={disable.isPending}
            onClick={() => {
              if (
                user.disabled ||
                confirm(
                  `Disable ${user.name}? They are logged out and their machines disconnect. Their data is kept.`,
                )
              ) {
                disable.mutate(!user.disabled);
              }
            }}
          >
            {user.disabled ? 'enable' : 'disable'}
          </button>
        </span>
      )}
      {password !== null && (
        <form
          className="w-full flex flex-row flex-wrap gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            reset.mutate(password);
          }}
        >
          <input
            className={inputClass}
            type="password"
            autoComplete="new-password"
            placeholder="new password (8+)"
            aria-label={`new password for ${user.name}`}
            minLength={8}
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <button
            type="submit"
            className={buttonClass}
            disabled={reset.isPending}
          >
            save
          </button>
          <button
            type="button"
            className={buttonClass}
            onClick={() => setPassword(null)}
          >
            cancel
          </button>
        </form>
      )}
      {reset.isSuccess && password === null && (
        <span className="w-full text-sm text-green">
          password changed; tell {user.name}
        </span>
      )}
      {error && (
        <span className="w-full text-sm text-red">{error.message}</span>
      )}
    </li>
  );
}
