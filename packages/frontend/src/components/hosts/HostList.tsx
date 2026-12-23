import { cn } from '@pi-aggregator/design';
import { Box } from '@pi-aggregator/design/components';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { renameHost, revokeHost, setHostAgents } from '#/lib/api';
import type { HostSummary } from '#/lib/dtos';
import { formatAgo } from '#/lib/utils';
import { buttonClass, dangerButtonClass, inputClass } from '../ui';
import { HostWidgets } from '../widgets';
import { HostPackages } from './HostPackages';
import { HostSharing } from './HostSharing';

function HostRow({ host }: { host: HostSummary }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [widgets, setWidgets] = useState(false);
  const [packages, setPackages] = useState(false);
  const owner = host.access === 'owner';
  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ['hosts'] });
  const rename = useMutation({
    mutationFn: (value: string) => renameHost(host.id, value),
    onSuccess: () => {
      setName(null);
      void invalidate();
    },
  });
  const revoke = useMutation({
    mutationFn: () => revokeHost(host.id),
    onSuccess: invalidate,
  });
  const agents = useMutation({
    mutationFn: () => setHostAgents(host.id, !host.agents),
    onSuccess: invalidate,
  });
  const revoked = host.revokedAt !== null;

  return (
    <li className="py-1 flex flex-row flex-wrap items-center gap-2">
      <span className={host.online ? 'text-green' : 'text-muted'}>●</span>
      {name === null ? (
        <span className={revoked ? 'line-through text-muted' : 'font-bold'}>
          {host.name}
        </span>
      ) : (
        <form
          className="flex flex-row gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            rename.mutate(name);
          }}
        >
          <input
            className={inputClass}
            value={name}
            maxLength={64}
            onChange={(e) => setName(e.target.value)}
            aria-label="host name"
          />
          <button type="submit" className={buttonClass}>
            save
          </button>
        </form>
      )}
      <span className="text-sm text-muted flex-1 whitespace-nowrap">
        {!owner &&
          `${host.ownerName}'s · ${host.access === 'drive' ? 'watch + prompt' : 'watch'} · `}
        {revoked
          ? 'revoked'
          : host.online
            ? host.daemon
              ? 'online · daemon'
              : 'online'
            : host.lastSeenAt
              ? `seen ${formatAgo(host.lastSeenAt)}`
              : 'never connected'}
      </span>
      {!revoked && name === null && (
        <span className="ml-auto flex flex-row flex-wrap gap-1">
          <button
            type="button"
            className={buttonClass}
            aria-expanded={widgets}
            onClick={() => setWidgets(!widgets)}
          >
            widgets
          </button>
          {owner && host.daemon && (
            <button
              type="button"
              className={buttonClass}
              aria-expanded={packages}
              title="the pi packages (extensions, skills) this machine loads"
              onClick={() => setPackages(!packages)}
            >
              packages
            </button>
          )}
          {owner && (
            <>
              <button
                type="button"
                // Same width either way (the labels are as long), green when agents may come in.
                className={cn(
                  buttonClass,
                  'min-w-[16ch]',
                  host.agents &&
                    'border-green text-green hover:bg-green hover:text-bg',
                )}
                aria-pressed={host.agents}
                title={
                  host.agents
                    ? 'Agents on your other machines may start and prompt sessions here (pimux_send). Click to block them.'
                    : 'Agents on your other machines may not use this machine. Click to allow them to start and prompt sessions here (pimux_send).'
                }
                disabled={agents.isPending}
                onClick={() => {
                  if (
                    host.agents ||
                    confirm(
                      `Let agents on your other machines start pi on "${host.name}" and prompt its sessions? They act with that pi's tools, as you would from the web.`,
                    )
                  ) {
                    agents.mutate();
                  }
                }}
              >
                {host.agents ? 'agents allowed' : 'agents blocked'}
              </button>
              <button
                type="button"
                className={buttonClass}
                aria-expanded={sharing}
                onClick={() => setSharing(!sharing)}
              >
                share
              </button>
              <button
                type="button"
                className={buttonClass}
                onClick={() => setName(host.name)}
              >
                rename
              </button>
              <button
                type="button"
                className={dangerButtonClass}
                disabled={revoke.isPending}
                onClick={() => {
                  if (
                    confirm(
                      `Revoke "${host.name}"? Its pi processes disconnect now, and it disappears with its sessions. Pairing the machine again (/pimux login) brings both back.`,
                    )
                  ) {
                    revoke.mutate();
                  }
                }}
              >
                revoke
              </button>
            </>
          )}
        </span>
      )}
      {widgets && (
        <div className="w-full">
          <HostWidgets hostId={host.id} canDrive={host.access !== 'read'} />
        </div>
      )}
      {packages && (
        <div className="w-full">
          <HostPackages hostId={host.id} />
        </div>
      )}
      {sharing && (
        <div className="w-full">
          <HostSharing hostId={host.id} />
        </div>
      )}
      {(rename.error || revoke.error || agents.error) && (
        <span className="text-red w-full">
          {(rename.error ?? revoke.error ?? agents.error)?.message}
        </span>
      )}
    </li>
  );
}

export function HostList({ hosts }: { hosts: HostSummary[] }) {
  return (
    <Box>
      <Box.Header title="hosts" uppercase />
      {hosts.length === 0 ? (
        <p className="text-muted">No machines yet.</p>
      ) : (
        <ul>
          {hosts.map((h) => (
            <HostRow key={h.id} host={h} />
          ))}
        </ul>
      )}
    </Box>
  );
}
