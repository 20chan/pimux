import { cn } from '@pi-aggregator/design';
import { Loader2 } from 'lucide-react';
import type { RowStatus } from '#/lib/sessionRows';

export function StatusBadge({ status }: { status: RowStatus }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 px-1.5 text-xs leading-5 border whitespace-nowrap',
        status === 'working' && 'border-yellow text-yellow font-bold',
        status === 'needs input' && 'border-red text-red font-bold',
        status === 'idle' && 'border-green text-green',
        (status === 'offline' || status === 'on disk') &&
          'border-muted/50 text-muted',
      )}
    >
      {status === 'working' ? (
        <Loader2 size={11} className="animate-spin" />
      ) : (
        <span
          className={cn(
            'inline-block size-1.5 rounded-full',
            status === 'needs input' && 'bg-red animate-pulse',
            status === 'idle' && 'bg-green',
            status === 'offline' && 'bg-muted',
            status === 'on disk' && 'border border-muted',
          )}
        />
      )}
      {status}
    </span>
  );
}
