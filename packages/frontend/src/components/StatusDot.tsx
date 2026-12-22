import { cn } from '@pi-aggregator/design';
import type { RowStatus } from '#/lib/sessionRows';

const COLOR: Record<RowStatus, string> = {
  working: 'bg-yellow',
  'needs input': 'bg-red',
  idle: 'bg-green',
  offline: 'bg-muted/60',
  'on disk': 'border border-muted',
};

// In side lists only states that need attention keep their color, so they stay quiet.
const QUIET: Record<RowStatus, string> = {
  ...COLOR,
  idle: 'bg-muted/70',
  offline: 'bg-muted/40',
};

export function StatusDot({
  status,
  quiet = false,
}: {
  status: RowStatus;
  quiet?: boolean;
}) {
  return (
    <span
      role="img"
      aria-label={status}
      title={status}
      className={cn(
        'inline-block size-2 shrink-0 rounded-full',
        (quiet ? QUIET : COLOR)[status],
      )}
    />
  );
}
