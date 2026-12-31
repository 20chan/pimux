import { cn } from '@pi-aggregator/design';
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

// 16px on phones: iOS zooms into smaller fields on focus. The info tab's other selects use it too.
export const selectClass = `${inputClass} w-full max-w-80 text-base sm:text-sm`;

export function SessionControls({
  base,
  state,
  access,
}: {
  base: string;
  state: SessionState | null;
  access: Access;
}) {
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
  const error = models.error ?? change.error;

  return (
    <>
      <dt>model</dt>
      <dd>
        {controllable ? (
          <select
            aria-label="model"
            className={selectClass}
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
            className={selectClass}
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
      {error && <dd className="col-span-2 text-red">{error.message}</dd>}
    </>
  );
}

interface Action {
  key: string;
  label: string;
  /** What it does, in a line. */
  what: string;
  danger?: boolean;
  pending: boolean;
  disabled?: boolean;
  /** Why it can't be done now. */
  why?: string;
  run: () => void;
}

/** What can be done to the session, each with what it does; the ones that end or remove something in red. */
export function useSessionActions({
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
  const controllable = Boolean(state && !state.readOnly && access !== 'read');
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
  // Hiding and deleting the mirror need pi closed: a daemon-run one is stopped for them while idle.
  const closable = !state?.connected || (state.daemon && !state.readOnly);
  const busy = Boolean(state?.live?.busy);
  const working = Boolean(
    state?.connected && (state.live?.busy || state.live?.pending),
  );
  const actions: Action[] = [];
  if (controllable) {
    actions.push({
      key: 'compact',
      label: 'compact',
      what: drivable
        ? 'summarize older messages to free context'
        : 'starts pi, then summarizes older messages to free context',
      pending: compact.isPending,
      disabled: busy,
      why: busy ? 'pi is working' : undefined,
      run: () => compact.mutate(),
    });
  }
  if (drivable) {
    actions.push({
      key: 'reload',
      label: 'reload',
      what: "pi's /reload: extensions, skills, prompts, themes and context files",
      pending: reload.isPending,
      disabled: busy,
      why: busy ? 'pi is working' : undefined,
      run: () => reload.mutate(),
    });
  }
  if (owner && closable) {
    actions.push({
      key: 'hide',
      label: 'hide',
      what: `hide from the lists until pi opens it again${state?.connected ? '; stops pi first' : ''}`,
      pending: hide.isPending,
      disabled: working,
      why: working ? 'pi is working: hide it once it is done' : undefined,
      run: () => hide.mutate(),
    });
  }
  if (owner && state?.daemon && state.connected) {
    actions.push({
      key: 'stop',
      label: 'stop process',
      what: 'end this pi (a working one is cut off); the next prompt starts it again',
      danger: true,
      pending: stop.isPending,
      run: () =>
        confirm('Stop this pi process? The session can be resumed later.') &&
        stop.mutate(),
    });
  }
  if (owner && closable) {
    actions.push({
      key: 'delete',
      label: 'delete mirror',
      what: `remove it and its subagents from pimux and hide it; the session file on the machine stays${state?.connected ? '; stops pi first' : ''}`,
      danger: true,
      pending: remove.isPending,
      disabled: working,
      why: working ? 'pi is working: delete it once it is done' : undefined,
      run: () =>
        confirm(
          `Delete this mirrored session (and its subagent children) from pimux, and hide it?${state?.connected ? ' Its pi is stopped first.' : ''} The pi session file on the host is kept.`,
        ) && remove.mutate(),
    });
  }
  const error =
    compact.error ?? remove.error ?? stop.error ?? reload.error ?? hide.error;
  return { actions, error };
}

function ActionButton({ action }: { action: Action }) {
  return (
    <button
      type="button"
      title={action.why ?? action.what}
      className={cn(action.danger ? dangerButtonClass : buttonClass, 'h-7')}
      disabled={action.pending || action.disabled}
      onClick={action.run}
    >
      {action.pending ? `${action.label}…` : action.label}
    </button>
  );
}

/** The session's actions as a section: the safe ones on a line, the red ones on the next; what each does on hover. */
export function ActionsSection({
  actions,
  error,
}: {
  actions: Action[];
  error: Error | null;
}) {
  if (actions.length === 0) {
    return null;
  }
  const row = (list: Action[]) =>
    list.length > 0 && (
      <div className="flex flex-row flex-wrap gap-1.5">
        {list.map((a) => (
          <ActionButton key={a.key} action={a} />
        ))}
      </div>
    );
  return (
    <section className="pb-4 text-sm">
      <div className="h-8 flex flex-row items-center px-(--pane-x) text-xs text-muted">
        actions
      </div>
      <div className="border-t border-muted/30 px-(--pane-x) pt-2.5 flex flex-col gap-1.5">
        {row(actions.filter((a) => !a.danger))}
        {row(actions.filter((a) => a.danger))}
        {error && <div className="text-red">{error.message}</div>}
      </div>
    </section>
  );
}
