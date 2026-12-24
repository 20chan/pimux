import { cn } from '@pi-aggregator/design';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { renameHost, revokeHost, setHostAgents } from '#/lib/api';
import type { HostSummary } from '#/lib/dtos';
import { formatAgo, formatDateShortTime } from '#/lib/utils';
import { buttonClass, dangerButtonClass, inputClass } from '../ui';
import { HostPackages } from './HostPackages';
import { HostSharing } from './HostSharing';
import { HostWidgetsTab } from './HostWidgetsTab';

type Tab = 'info' | 'widgets' | 'packages' | 'shares';
const TAB_KEY = 'agg-host-tab';

/** "online" (its daemon is there), "online, no daemon" (terminal pi only), "seen 3h ago", …: one line for a machine. */
export function hostStatus(host: HostSummary) {
  return host.revokedAt
    ? 'revoked'
    : host.online
      ? host.daemon
        ? 'online'
        : 'online, no daemon'
      : host.lastSeenAt
        ? `seen ${formatAgo(host.lastSeenAt)}`
        : 'never connected';
}

export const accessLabel = (host: HostSummary) =>
  host.access === 'owner'
    ? 'yours'
    : `${host.ownerName}'s, ${host.access === 'drive' ? 'watch + prompt' : 'watch'}`;

export interface HostInspectorProps {
  host: HostSummary;
  sessions: number;
  /** In the drawer: closes it. */
  onClose?: () => void;
}

/** A machine's details beside the machine list (xl), or in a drawer, as a session's are. */
export function HostInspector({ host, sessions, onClose }: HostInspectorProps) {
  const owner = host.access === 'owner';
  const tabs: Tab[] = [
    'info',
    'widgets',
    ...(owner && host.daemon ? (['packages'] as const) : []),
    ...(owner ? (['shares'] as const) : []),
  ];
  const [tab, setTab] = useState<Tab>(
    () => (localStorage.getItem(TAB_KEY) as Tab | null) ?? 'info',
  );
  const shown = tabs.includes(tab) ? tab : 'info';
  return (
    <div className="flex flex-col min-h-0 h-full">
      <div
        className="h-9 shrink-0 flex flex-row overflow-x-auto text-sm [scrollbar-width:none]"
        role="tablist"
      >
        {tabs.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={shown === t}
            className={cn(
              'flex-1 shrink-0 px-1.5 cursor-pointer whitespace-nowrap',
              shown === t
                ? 'text-fg shadow-[inset_0_-1px_0_var(--color-muted)]'
                : 'text-muted hover:text-fg',
            )}
            onClick={() => {
              localStorage.setItem(TAB_KEY, t);
              setTab(t);
            }}
          >
            {t}
          </button>
        ))}
        {onClose && (
          <button
            type="button"
            aria-label="close details"
            className="absolute right-0 top-0 size-9 flex items-center justify-center cursor-pointer text-muted hover:text-fg"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        )}
      </div>
      <div className="flex-1 overflow-y-auto">
        {shown === 'info' && (
          <Info key={host.id} host={host} sessions={sessions} />
        )}
        {/* Each tab has its own padding, as a session's do: lists run edge to edge. */}
        {shown === 'widgets' && <HostWidgetsTab host={host} />}
        {shown === 'packages' && <HostPackages hostId={host.id} />}
        {shown === 'shares' && <HostSharing hostId={host.id} />}
      </div>
    </div>
  );
}

function Info({ host, sessions }: Omit<HostInspectorProps, 'onClose'>) {
  const queryClient = useQueryClient();
  const [renaming, setRenaming] = useState(false);
  const owner = host.access === 'owner';
  const revoked = host.revokedAt !== null;
  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ['hosts'] });
  const revoke = useMutation({
    mutationFn: () => revokeHost(host.id),
    onSuccess: invalidate,
  });
  const agents = useMutation({
    mutationFn: () => setHostAgents(host.id, !host.agents),
    onSuccess: invalidate,
  });
  const error = revoke.error ?? agents.error;
  return (
    <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-2 items-baseline px-(--pane-x) py-2 text-sm [&>dt]:text-muted [&>dd]:min-w-0">
      <dt>name</dt>
      <dd>
        {renaming ? (
          <HostNameEditor host={host} onDone={() => setRenaming(false)} />
        ) : (
          <div className="flex flex-row items-baseline gap-2">
            <span className={cn('break-words', revoked && 'line-through')}>
              {host.name}
            </span>
            {owner && !revoked && (
              <button
                type="button"
                className="ml-auto shrink-0 text-muted underline cursor-pointer hover:text-fg"
                onClick={() => setRenaming(true)}
              >
                rename
              </button>
            )}
          </div>
        )}
      </dd>
      <dt>status</dt>
      <dd>{hostStatus(host)}</dd>
      <dt>access</dt>
      <dd>{accessLabel(host)}</dd>
      <dt>sessions</dt>
      <dd>{sessions}</dd>
      <dt>paired</dt>
      <dd>{formatDateShortTime(host.createdAt)}</dd>
      {owner && !revoked && (
        <>
          <dt title="agents on your other machines (pimux_send)">agents</dt>
          <dd>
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
          </dd>
          <dt>actions</dt>
          <dd className="flex flex-row flex-wrap gap-1">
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
          </dd>
        </>
      )}
      {error && <dd className="col-span-2 text-red">{error.message}</dd>}
    </dl>
  );
}

function HostNameEditor({
  host,
  onDone,
}: {
  host: HostSummary;
  onDone: () => void;
}) {
  const [value, setValue] = useState(host.name);
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: () => renameHost(host.id, value),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['hosts'] });
      onDone();
    },
  });
  return (
    <form
      className="flex flex-row flex-wrap items-center gap-1 min-w-0 flex-1"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <input
        className={`${inputClass} flex-1 min-w-40 font-bold`}
        value={value}
        maxLength={64}
        aria-label="machine name"
        // biome-ignore lint/a11y/noAutofocus: opened by an explicit click on rename
        autoFocus
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && onDone()}
      />
      <button
        type="submit"
        className={buttonClass}
        disabled={save.isPending || !value.trim()}
      >
        save
      </button>
      <button type="button" className={buttonClass} onClick={onDone}>
        cancel
      </button>
      {save.error && (
        <span className="text-red text-sm w-full">{save.error.message}</span>
      )}
    </form>
  );
}

/** Below xl: the details slide in from the right (full screen on phones), as a session's do. */
export function HostDrawer(
  props: HostInspectorProps & { onClose: () => void },
) {
  const { onClose } = props;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return createPortal(
    <div className="xl:hidden [--pane-x:var(--layout-padding)]">
      <button
        type="button"
        aria-hidden="true"
        tabIndex={-1}
        className="fixed inset-0 z-80 bg-fg/30 cursor-default"
        onClick={onClose}
      />
      <div className="fixed inset-y-0 right-0 z-90 w-full sm:w-96 bg-bg sm:border-l sm:border-muted pb-[env(safe-area-inset-bottom)] [&_[role=tablist]]:pr-9 [&_[role=tablist]]:relative">
        <HostInspector {...props} />
      </div>
    </div>,
    document.body,
  );
}
