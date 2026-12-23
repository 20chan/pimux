import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { changePackages, fetchPackages, type PiPackage } from '#/lib/api';
import { buttonClass, dangerButtonClass, inputClass } from '../ui';

const PIMUX_WARNING =
  "This is pimux itself: without it, terminal pi on this machine stop reaching pimux (the host daemon's sessions keep it).";

/** A machine's pi packages (its ~/.pi/agent/settings.json), run through its host daemon. */
export function HostPackages({ hostId }: { hostId: string }) {
  const queryClient = useQueryClient();
  const list = useQuery({
    queryKey: ['packages', hostId],
    queryFn: () => fetchPackages(hostId),
  });
  const [source, setSource] = useState('');
  const [output, setOutput] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: (body: Parameters<typeof changePackages>[1]) =>
      changePackages(hostId, body),
    onSuccess: (result, body) => {
      setOutput(result.output ?? null);
      if (body.op === 'install') {
        setSource('');
      }
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ['packages', hostId] }),
  });
  const toggle = (p: PiPackage) => {
    if (
      p.enabled &&
      p.pimux &&
      !confirm(`Turn off ${p.source}? ${PIMUX_WARNING}`)
    ) {
      return;
    }
    run.mutate({ op: p.enabled ? 'disable' : 'enable', source: p.source });
  };
  const remove = (p: PiPackage) => {
    if (
      confirm(
        `Remove ${p.source} from this machine's pi?${p.pimux ? ` ${PIMUX_WARNING}` : ''}`,
      )
    ) {
      run.mutate({ op: 'remove', source: p.source });
    }
  };

  return (
    <div className="text-sm space-y-2 pt-1 pl-5">
      <p className="text-muted">
        The pi packages this machine loads (
        <code>~/.pi/agent/settings.json</code>). Running pi load changes after{' '}
        <code>/reload</code>; the host daemon&apos;s sessions when they start
        again.
      </p>
      {list.error && <p className="text-red">{list.error.message}</p>}
      {list.data && list.data.packages.length === 0 && (
        <p className="text-muted">No packages yet.</p>
      )}
      <ul>
        {list.data?.packages.map((p) => (
          <li
            key={p.source}
            className="flex flex-row items-center gap-2 py-0.5"
          >
            <label className="flex flex-row items-center gap-2 min-w-0 flex-1 cursor-pointer">
              <input
                type="checkbox"
                checked={p.enabled}
                disabled={run.isPending}
                onChange={() => toggle(p)}
              />
              <span
                className={
                  p.enabled ? 'truncate' : 'truncate text-muted line-through'
                }
              >
                {p.source}
              </span>
              {p.pimux && (
                <span className="text-xs text-muted shrink-0">pimux</span>
              )}
              {p.filtered && (
                <span
                  className="text-xs text-muted shrink-0"
                  title="narrowed to some of its resources in settings.json"
                >
                  filtered
                </span>
              )}
            </label>
            <button
              type="button"
              className={dangerButtonClass}
              disabled={run.isPending}
              onClick={() => remove(p)}
            >
              remove
            </button>
          </li>
        ))}
      </ul>
      <form
        className="flex flex-row flex-wrap gap-1"
        onSubmit={(e) => {
          e.preventDefault();
          if (source.trim()) {
            run.mutate({ op: 'install', source: source.trim() });
          }
        }}
      >
        <input
          className={`${inputClass} flex-1 min-w-48`}
          value={source}
          onChange={(e) => setSource(e.target.value)}
          placeholder="npm:pi-web-access, git:github.com/user/repo or a path"
          aria-label="package to install"
        />
        <button
          type="submit"
          className={buttonClass}
          disabled={run.isPending || !source.trim()}
        >
          {run.isPending && run.variables?.op === 'install'
            ? 'installing…'
            : 'install'}
        </button>
        <button
          type="button"
          className={buttonClass}
          disabled={run.isPending}
          onClick={() => run.mutate({ op: 'update' })}
        >
          {run.isPending && run.variables?.op === 'update'
            ? 'updating…'
            : 'update all'}
        </button>
      </form>
      {run.error && (
        <pre className="text-red whitespace-pre-wrap text-xs">
          {run.error.message}
        </pre>
      )}
      {output && !run.error && (
        <pre className="text-muted whitespace-pre-wrap text-xs">{output}</pre>
      )}
    </div>
  );
}
