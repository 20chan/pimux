import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { createPairingCode } from '#/lib/api';
import { authConfigQueryOptions } from '../queries';

function useSecondsLeft(expiresAt: string | undefined) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!expiresAt) {
      return;
    }
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);
  return expiresAt
    ? Math.max(0, Math.floor((new Date(expiresAt).getTime() - now) / 1000))
    : 0;
}

export const SETUP_GUIDE =
  'https://github.com/20chan/pimux/blob/main/README.md';
// As the sessions page's "filters" button: the session bar's own control.
const barButton =
  'h-7 px-2 border border-muted/60 text-sm cursor-pointer hover:border-fg disabled:opacity-50';

/** A one-time code for `/pimux login` on a new machine, and the seconds it has left. */
export function usePairingCode() {
  const create = useMutation({ mutationFn: createPairingCode });
  const left = useSecondsLeft(create.data?.expiresAt);
  return { create, left, active: Boolean(create.data && left > 0) };
}

/** For the machines bar: the code, or the button that makes one. */
export function PairingCard({
  pairing,
}: {
  pairing: ReturnType<typeof usePairingCode>;
}) {
  const { create, left, active } = pairing;

  return (
    <div className="flex flex-row items-center gap-3 text-sm">
      {active ? (
        <span className="flex flex-row items-baseline gap-2">
          <span className="font-bold tracking-widest select-all">
            {create.data?.code}
          </span>
          <span className="text-xs text-muted tabular-nums">
            {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}
          </span>
        </span>
      ) : (
        <button
          type="button"
          className={barButton}
          title="a one-time code for /pimux login on the new machine"
          disabled={create.isPending}
          onClick={() => create.mutate()}
        >
          {create.data ? 'new code' : 'pairing code'}
        </button>
      )}
      {create.error && (
        <span className="text-red text-xs">{create.error.message}</span>
      )}
    </div>
  );
}

/** Under the bar while a code is shown: what to run on the new machine, with this server's address. */
export function PairingCommand({ code }: { code: string }) {
  const origin =
    useQuery(authConfigQueryOptions).data?.baseUrl ?? location.origin;
  return (
    <p className="py-2 text-sm border-b border-muted/40">
      In pi on the new machine, run{' '}
      <code className="inline-block max-w-full break-all bg-fg/10 px-1 select-all">
        /pimux login {origin}
      </code>{' '}
      and enter <b className="tracking-widest">{code}</b>.
    </p>
  );
}
