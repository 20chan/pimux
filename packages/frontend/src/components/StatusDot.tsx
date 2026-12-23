import { cn } from '@pi-aggregator/design';
import type { RowStatus } from '#/lib/sessionRows';

const COLOR: Record<RowStatus, string> = {
  working: 'bg-yellow',
  'needs input': 'bg-red',
  idle: 'bg-green',
  offline: 'bg-muted/60',
  'on disk': 'border border-muted',
};

// In side lists the dots are a little quieter: offline fades further. Live states keep their color.
const QUIET: Record<RowStatus, string> = {
  ...COLOR,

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
