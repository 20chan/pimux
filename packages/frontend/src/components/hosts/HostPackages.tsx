import { cn } from '@pi-aggregator/design';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import {
  changePackages,
  fetchPackages,
  fetchPackageUpdates,
  type PiPackage,
} from '#/lib/api';
import { buttonClass, dangerButtonClass, inputClass } from '../ui';
import { linkAction, PaneItem, PaneSection } from './PaneSection';

const PIMUX_WARNING =
  "This is pimux itself: without it, terminal pi on this machine stop reaching pimux (the host daemon's sessions keep it).";

/** A machine's pi and its packages (its ~/.pi/agent/settings.json), run through its host daemon. */
export function HostPackages({ hostId }: { hostId: string }) {
  const queryClient = useQueryClient();
  const list = useQuery({
    queryKey: ['packages', hostId],
    queryFn: () => fetchPackages(hostId),
  });
  const updates = useQuery({
    queryKey: ['packages', hostId, 'updates'],
    queryFn: () => fetchPackageUpdates(hostId),
    staleTime: 5 * 60_000,
  });
  const [open, setOpen] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const [output, setOutput] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: (body: Parameters<typeof changePackages>[1]) =>
      changePackages(hostId, body),
    onSuccess: (result, body) => {
      setOutput(result.output ?? null);
      if (body.op === 'install') {
        setInstalling(false);
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['packages', hostId] });
      void queryClient.invalidateQueries({ queryKey: ['hosts'] });
    },
  });
  const pending = (op: string, source?: string) =>
    run.isPending &&
    run.variables?.op === op &&
    run.variables.source === source;
  const updatable = new Set(updates.data?.updates ?? []);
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
  const packages = list.data?.packages;

  return (
    <div className="pt-1">
      {/* One line: the version new sessions start with, and its update. */}
      <div className="h-8 flex flex-row items-center gap-1.5 px-(--pane-x) text-sm">
        <span>pi</span>
        <span className="tabular-nums">
          {list.data?.pi?.version ?? (list.isPending ? '…' : 'unknown')}
        </span>
        <button
          type="button"
          className={`${linkAction} ml-auto text-xs`}
          title="pi update self: sessions already running keep their pi, new ones start the updated one"
          disabled={run.isPending}
          onClick={() => run.mutate({ op: 'updatePi' })}
        >
          {pending('updatePi') ? 'updating…' : 'update pi'}
        </button>
      </div>
      <PaneSection
        title="packages"
        count={packages?.length}
        actions={
          <>
            <button
              type="button"
              className={linkAction}
              disabled={run.isPending}
              onClick={() => run.mutate({ op: 'update' })}
            >
              {pending('update') ? 'updating…' : 'update all'}
            </button>
            {!installing && (
              <button
                type="button"
                className={linkAction}
                onClick={() => setInstalling(true)}
              >
                install
              </button>
            )}
          </>
        }
      >
        {installing && (
          <Install
            busy={pending('install', run.variables?.source)}
            onInstall={(source) => run.mutate({ op: 'install', source })}
            onCancel={() => setInstalling(false)}
          />
        )}
        {list.error && (
          <p className="px-(--pane-x) py-1.5 text-sm text-red">
            {list.error.message}
          </p>
        )}
        {packages?.length === 0 && !installing && (
          <p className="px-(--pane-x) py-1.5 text-sm text-muted border-b border-muted/30">
            None yet.
          </p>
        )}
        {packages?.map((p) => {
          const update = () => run.mutate({ op: 'update', source: p.source });
          return (
            <PaneItem
              key={p.source}
              title={
                <>
                  <span className={cn(!p.enabled && 'text-muted line-through')}>
                    {p.source}
                  </span>
                  {p.pimux && (
                    <span className="text-xs text-muted"> pimux</span>
                  )}
                </>
              }
              side={
                <span className="tabular-nums">
                  {!p.enabled && <span className="mr-2">off</span>}
                  {/* A newer version is out: its update is among the row's buttons. */}
                  <span
                    className={
                      updatable.has(p.source) ? 'text-yellow' : undefined
                    }
                    title={
                      updatable.has(p.source) ? 'update available' : undefined
                    }
                  >
                    {p.version}
                  </span>
                </span>
              }
              open={open === p.source}
              onToggle={() => setOpen(open === p.source ? null : p.source)}
            >
              <div className="flex flex-row flex-wrap items-center gap-1">
                <button
                  type="button"
                  className={buttonClass}
                  disabled={run.isPending}
                  onClick={() => toggle(p)}
                >
                  {p.enabled ? 'turn off' : 'turn on'}
                </button>
                {updatable.has(p.source) && (
                  <button
                    type="button"
                    className={cn(
                      buttonClass,
                      'ml-auto border-yellow text-yellow hover:bg-yellow hover:text-bg',
                    )}
                    title={`pi update ${p.source}`}
                    disabled={run.isPending}
                    onClick={update}
                  >
                    {pending('update', p.source) ? 'updating…' : 'update'}
                  </button>
                )}
                <button
                  type="button"
                  className={cn(
                    dangerButtonClass,
                    !updatable.has(p.source) && 'ml-auto',
                  )}
                  disabled={run.isPending}
                  onClick={() => remove(p)}
                >
                  remove
                </button>
              </div>
            </PaneItem>
          );
        })}
        {(run.error || output) && (
          <pre
            className={cn(
              'px-(--pane-x) py-2 whitespace-pre-wrap text-xs',
              run.error ? 'text-red' : 'text-muted',
            )}
          >
            {run.error?.message ?? output}
          </pre>
        )}
      </PaneSection>
      <p className="px-(--pane-x) text-xs text-muted">
        Running pi pick up changes after /reload; the daemon&apos;s sessions
        when they start again.
      </p>
    </div>
  );
}

function Install({
  busy,
  onInstall,
  onCancel,
}: {
  busy: boolean;
  onInstall: (source: string) => void;
  onCancel: () => void;
}) {
  const [source, setSource] = useState('');
  return (
    <form
      className="px-(--pane-x) py-2 flex flex-row flex-wrap gap-1 border-b border-muted/30 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        if (source.trim()) {
          onInstall(source.trim());
        }
      }}
    >
      <input
        className={`${inputClass} w-full`}
        value={source}
        // biome-ignore lint/a11y/noAutofocus: opened by an explicit click on install
        autoFocus
        onChange={(e) => setSource(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && onCancel()}
        placeholder="npm:pi-web-access, git:github.com/user/repo or a path"
        aria-label="package to install"
      />
      <button
        type="submit"
        className={`${buttonClass} ml-auto`}
        disabled={busy || !source.trim()}
      >
        {busy ? 'installing…' : 'install'}
      </button>
      <button type="button" className={buttonClass} onClick={onCancel}>
        cancel
      </button>
    </form>
  );
}
