import { cn } from '@pi-aggregator/design';
import { Link } from '@tanstack/react-router';
import type { HostSummary } from '#/lib/dtos';
import { formatAgo, formatDateShortTime } from '#/lib/utils';
import { StatusDot } from '../StatusDot';
import { accessLabel, hostStatus } from './HostInspector';

// As the sessions table: same row height, header, hover; any cell opens the machine.
const ROW = 'h-7.5';
const rowLink =
  'after:absolute after:inset-0 text-left cursor-pointer min-w-0 flex-1 basis-0 truncate';

const dot = (h: HostSummary) => (h.online ? 'idle' : 'offline');

/** The machines, one row each, laid out like the sessions table (cards on phones). */
export function HostTable({
  hosts,
  sessionsOf,
  selected,
}: {
  hosts: HostSummary[];
  sessionsOf: (hostId: string) => number;
  selected: string | undefined;
}) {
  const th = 'font-normal text-muted h-7 pr-3 whitespace-nowrap text-left';
  return (
    <div className="@container">
      <table className="w-full table-fixed text-sm border-collapse">
        <thead className="@max-xl:hidden">
          <tr>
            <th className={cn(th, 'w-36')}>Status</th>
            <th className={th}>Machine</th>
            <th className={cn(th, 'w-40 hidden @2xl:table-cell')}>Last seen</th>
            <th className={cn(th, 'w-24 hidden @2xl:table-cell')}>pi</th>
            <th className={cn(th, 'w-20 text-right hidden @xl:table-cell')}>
              Sessions
            </th>
          </tr>
        </thead>
        <tbody>
          {hosts.map((h) => (
            <tr
              key={h.id}
              className={cn(
                ROW,
                'group relative',
                selected === h.id ? 'bg-fg/10' : 'hover:bg-fg/6',
              )}
            >
              <td className="pr-3 whitespace-nowrap hidden @xl:table-cell text-muted">
                <span className="flex items-center gap-1.5 text-xs">
                  <StatusDot status={dot(h)} />
                  {h.revokedAt
                    ? 'revoked'
                    : h.online
                      ? h.daemon
                        ? 'online'
                        : 'online, no daemon'
                      : 'offline'}
                </span>
              </td>
              <td className="pr-3 whitespace-nowrap overflow-hidden @max-xl:py-1">
                <div className="flex flex-row flex-wrap items-center gap-x-1.5 min-w-0">
                  <span className="@xl:hidden flex">
                    <StatusDot status={dot(h)} />
                  </span>
                  <Link
                    to="/hosts"
                    search={{ host: h.id }}
                    className={cn(rowLink, h.revokedAt && 'line-through')}
                  >
                    {h.name}
                  </Link>
                  {/* What the narrow table hides goes on a second line under the name. */}
                  <span className="@xl:hidden basis-full pl-3.5 min-w-0 truncate text-xs text-muted">
                    {hostStatus(h)}, {sessionsOf(h.id)}{' '}
                    {sessionsOf(h.id) === 1 ? 'session' : 'sessions'}
                    {h.access !== 'owner' && `, ${accessLabel(h)}`}
                  </span>
                </div>
              </td>
              <td className="pr-3 whitespace-nowrap text-muted hidden @2xl:table-cell">
                {h.online ? (
                  'now'
                ) : h.lastSeenAt ? (
                  <span title={formatDateShortTime(h.lastSeenAt)}>
                    {formatAgo(h.lastSeenAt)}
                  </span>
                ) : (
                  'never'
                )}
              </td>
              <td className="pr-3 whitespace-nowrap text-muted tabular-nums hidden @2xl:table-cell">
                {h.piVersion ?? ''}
              </td>
              <td className="pr-3 text-right tabular-nums text-muted hidden @xl:table-cell">
                {sessionsOf(h.id)}
              </td>
            </tr>
          ))}
          {hosts.length === 0 && (
            <tr>
              <td colSpan={5} className="py-4 text-muted">
                No machines yet: pair one with a pairing code (setup guide
                above).
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
