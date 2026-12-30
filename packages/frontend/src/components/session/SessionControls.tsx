import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import {
  compactSession,
  deleteSession,
  fetchModels,
  reloadSession,
  setHidden,
  setModel,
  stopSession,
} from '#/lib/api';
import type { Access, SessionState } from '#/lib/dtos';
import { buttonClass, dangerButtonClass, inputClass } from '../ui';

export function SessionControls({
  base,
  state,
  access,
}: {
  base: string;
  state: SessionState | null;
  access: Access;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const owner = access === 'owner';
  const drivable = Boolean(
    state?.connected && !state.readOnly && access !== 'read',
  );
  // Offline too: the server starts pi on the session first (as a prompt does). Then the model list is asked for only
  // once someone opens a select, so looking at a closed session doesn't start it.
  const controllable = Boolean(state && !state.readOnly && access !== 'read');
  const [wantModels, setWantModels] = useState(false);

  const models = useQuery({
    queryKey: ['models', base],
    queryFn: () => fetchModels(base),
    enabled: drivable || (controllable && wantModels),
    staleTime: 60_000,
  });
  const loading = models.isFetching && !models.data;
  const change = useMutation({
    mutationFn: (body: { model?: string; thinking?: string }) =>
      setModel(base, body),
  });
  const compact = useMutation({ mutationFn: () => compactSession(base) });
  const remove = useMutation({
    mutationFn: () => deleteSession(base),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['sessions'] });
      await navigate({ to: '/' });
    },
  });
  const stop = useMutation({ mutationFn: () => stopSession(base) });
  const reload = useMutation({ mutationFn: () => reloadSession(base) });
  const hide = useMutation({
    mutationFn: () =>
      setHidden(base, true, state?.name ?? state?.title ?? undefined),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['sessions'] });
      await navigate({ to: '/' });
    },
  });
  const error =
    models.error ??
    change.error ??
    compact.error ??
    remove.error ??
    stop.error ??
    reload.error ??
    hide.error;

  // Hiding and deleting the mirror need pi closed: a daemon-run one is stopped for them while idle.
  const closable = !state?.connected || (state.daemon && !state.readOnly);
  const working = Boolean(
    state?.connected && (state.live?.busy || state.live?.pending),
  );
  const stopsFirst = state?.connected ? ' (stops pi first)' : '';

  const showActions =
    controllable ||
    (owner && state?.connected && state.daemon) ||
    (owner && !state?.connected);

  return (
    <>
      <dt>model</dt>
      <dd>
        {controllable ? (
          <select
            aria-label="model"
            className={`${inputClass} w-full max-w-80`}
            value={state?.model ?? ''}
            disabled={change.isPending}
            onFocus={() => setWantModels(true)}
            onPointerDown={() => setWantModels(true)}
            onChange={(e) => change.mutate({ model: e.target.value })}
          >
            {!models.data && (
              <option value={state?.model ?? ''}>
                {loading
                  ? drivable
                    ? '…'
                    : 'starting pi…'
                  : (state?.model ?? '…')}
              </option>
            )}
            {models.data?.models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id}
              </option>
            ))}
          </select>
        ) : (
          (state?.model ?? 'unknown')
        )}
      </dd>
      <dt>thinking</dt>
      <dd>
        {controllable ? (
          <select
            aria-label="thinking"
            className={`${inputClass} w-full max-w-80`}
            value={state?.thinking ?? 'off'}
            disabled={change.isPending}
            onFocus={() => setWantModels(true)}
            onPointerDown={() => setWantModels(true)}
            onChange={(e) => change.mutate({ thinking: e.target.value })}
          >
            {(models.data?.thinkingLevels ?? [state?.thinking ?? 'off']).map(
              (level) => (
                <option key={level} value={level}>
                  {level}
                </option>
              ),
            )}
          </select>
        ) : (
          (state?.thinking ?? 'off')
        )}
      </dd>
      {showActions && (
        <>
          <dt>actions</dt>
          <dd className="flex flex-row flex-wrap gap-1">
            {controllable && (
              <button
                type="button"
                className={buttonClass}
                title={
                  drivable
                    ? undefined
                    : 'starts pi on the session first, then compacts it'
                }
                disabled={compact.isPending || state?.live?.busy}
                onClick={() => compact.mutate()}
              >
                {compact.isPending && !drivable ? 'starting pi…' : 'compact'}
              </button>
            )}
            {drivable && (
              <button
                type="button"
                className={buttonClass}
                title="pi's /reload: extensions, skills, prompts, themes and context files"
                disabled={reload.isPending || state?.live?.busy}
                onClick={() => reload.mutate()}
              >
                {reload.isPending ? 'reloading…' : 'reload'}
              </button>
            )}
            {owner && closable && (
              <button
                type="button"
                className={buttonClass}
                title={
                  working
                    ? 'pi is working: hide it once it is done'
                    : `hide from the lists; it comes back when pi opens it again${stopsFirst}`
                }
                disabled={hide.isPending || working}
                onClick={() => hide.mutate()}
              >
                hide
              </button>
            )}
            {owner && state?.daemon && state.connected && (
              <button
                type="button"
                className={dangerButtonClass}
                disabled={stop.isPending}
                onClick={() => {
                  if (
                    confirm(
                      'Stop this pi process? The session can be resumed later.',
                    )
                  ) {
                    stop.mutate();
                  }
                }}
              >
                stop process
              </button>
            )}
            {owner && closable && (
              <button
                type="button"
                className={dangerButtonClass}
                title={
                  working
                    ? 'pi is working: delete it once it is done'
                    : undefined
                }
                disabled={remove.isPending || working}
                onClick={() => {
                  if (
                    confirm(
                      `Delete this mirrored session (and its subagent children) from pimux, and hide it?${state?.connected ? ' Its pi is stopped first.' : ''} The pi session file on the host is kept.`,
                    )
                  ) {
                    remove.mutate();
                  }
                }}
              >
                delete mirror
              </button>
            )}
          </dd>
        </>
      )}
      {error && <dd className="col-span-2 text-red">{error.message}</dd>}
    </>
  );
}
