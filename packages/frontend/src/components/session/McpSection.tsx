import { cn } from '@pi-aggregator/design';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { changeMcp, fetchMcp, reloadSession } from '#/lib/api';
import type { Access, McpServer } from '#/lib/dtos';
import { linkAction, PaneItem, PaneSection } from '../hosts/PaneSection';
import { buttonClass, inputClass } from '../ui';

const EXPOSURES: { value: McpServer['exposure']; label: string }[] = [
  { value: 'codemode', label: 'codemode: from scripts' },
  { value: 'deferred', label: 'deferred: found by tool search' },
  { value: 'direct', label: 'direct: always declared' },
  { value: 'hidden', label: 'hidden: unreachable' },
];

const tools = (n: number) => `${n} ${n === 1 ? 'tool' : 'tools'}`;

/** What the row says on the right: its state as pi's /mcp shows it, in a word or two. */
function stateOf(s: McpServer, exact: boolean) {
  if (!s.enabled) {
    return { text: 'off', className: 'text-muted' };
  }
  if (!exact) {
    return s.tools > 0
      ? { text: tools(s.tools) }
      : { text: 'no tools yet', className: 'text-muted' };
  }
  switch (s.state) {
    case 'connected':
      return { text: `${tools(s.tools)}${s.resources ? ', resources' : ''}` };
    case 'needs-auth':
      return { text: 'needs sign-in', className: 'text-yellow' };
    case 'failed':
      return { text: 'failed', className: 'text-red' };
    case 'disconnected':
      return { text: 'disconnected', className: 'text-muted' };
    default:
      return { text: 'connecting…', className: 'text-muted' };
  }
}

/** The session's MCP servers, like pi's `/mcp`: their state, and reconnect, sign-in, on/off and exposure. */
export function McpSection({
  base,
  access,
  connected,
}: {
  base: string;
  access: Access;
  /** Its pi runs: asked again when it starts or stops. */
  connected: boolean;
}) {
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: ['mcp', base, connected],
    queryFn: () => fetchMcp(base),
    retry: false,
    refetchInterval: (q) => (q.state.data?.checking ? 3000 : false),
  });
  const [open, setOpen] = useState<string | null>(null);
  const [output, setOutput] = useState<string | null>(null);
  const change = useMutation({
    mutationFn: (body: Parameters<typeof changeMcp>[1]) =>
      changeMcp(base, body),
    onSuccess: (r) => setOutput(r.output ?? null),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['mcp', base] }),
  });
  // pi's /reload: pi applies mcp.json again; the session drops and comes back meanwhile.
  const reload = useMutation({
    mutationFn: () => reloadSession(base),
    onSettled: () =>
      setTimeout(
        () => queryClient.invalidateQueries({ queryKey: ['mcp', base] }),
        3000,
      ),
  });
  const owner = access === 'owner';
  const canAct = access !== 'read';
  const data = status.data;
  if (status.isPending) {
    return null;
  }
  return (
    <PaneSection
      title="mcp"
      count={data?.servers.length}
      actions={
        <button
          type="button"
          className={linkAction}
          disabled={status.isFetching}
          onClick={() => void status.refetch()}
        >
          refresh
        </button>
      }
    >
      {data?.checking && (
        <p className="px-(--pane-x) py-1.5 text-xs text-muted border-b border-muted/30">
          pi is still connecting its servers (an unreachable one takes up to a
          minute).
        </p>
      )}
      {data?.terminal && (
        <p className="px-(--pane-x) py-1.5 text-xs text-muted border-b border-muted/30">
          This pi runs in a terminal: states here come from the tools each
          server gave it. /mcp there shows sign-ins and errors.
        </p>
      )}
      {data?.pending && (
        <p className="px-(--pane-x) py-1.5 text-xs text-yellow border-b border-muted/30">
          Saved. This pi applies it when it reloads.{' '}
          {canAct && (
            <button
              type="button"
              className="underline cursor-pointer"
              disabled={reload.isPending}
              onClick={() => reload.mutate()}
            >
              {reload.isPending ? 'reloading…' : 'reload'}
            </button>
          )}
          {reload.error && (
            <span className="text-red"> {reload.error.message}</span>
          )}
        </p>
      )}
      {status.error && (
        <p className="px-(--pane-x) py-1.5 text-sm text-muted border-b border-muted/30">
          {status.error.message}
        </p>
      )}
      {data?.servers.length === 0 && (
        <p className="px-(--pane-x) py-1.5 text-sm text-muted border-b border-muted/30">
          No MCP servers. Add them with pi mcp add on the machine.
        </p>
      )}
      {data?.servers.map((s) => {
        const state = stateOf(s, data.exact);
        return (
          <PaneItem
            key={s.name}
            title={
              <span className={s.enabled ? undefined : 'text-muted'}>
                {s.name}
              </span>
            }
            side={<span className={state.className}>{state.text}</span>}
            open={open === s.name}
            onToggle={() => setOpen(open === s.name ? null : s.name)}
          >
            <dl className="grid grid-cols-[5rem_minmax(0,1fr)] gap-x-3 gap-y-1 items-baseline [&>dt]:text-muted [&>dd]:min-w-0">
              <dt>{s.kind === 'http' ? 'url' : 'command'}</dt>
              <dd className="break-all">{s.transport}</dd>
              <dt>from</dt>
              <dd>
                {s.source === 'user' ? '~/.pi/agent/mcp.json' : '.pi/mcp.json'}
              </dd>
              <dt>exposure</dt>
              <dd>
                {owner ? (
                  <select
                    className={`${inputClass} w-full`}
                    value={s.exposure}
                    disabled={change.isPending}
                    onChange={(e) =>
                      change.mutate({
                        op: 'exposure',
                        server: s.name,
                        exposure: e.target.value as McpServer['exposure'],
                      })
                    }
                    aria-label={`exposure of ${s.name}`}
                  >
                    {EXPOSURES.map((x) => (
                      <option key={x.value} value={x.value}>
                        {x.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  s.exposure
                )}
              </dd>
            </dl>
            {s.error && (
              <pre className="mt-1 text-xs text-red whitespace-pre-wrap break-words">
                {s.error}
              </pre>
            )}
            {canAct && (
              <div className="mt-2 flex flex-row flex-wrap items-center gap-1">
                {s.enabled && (
                  <button
                    type="button"
                    className={buttonClass}
                    disabled={change.isPending}
                    onClick={() =>
                      change.mutate({ op: 'reconnect', server: s.name })
                    }
                  >
                    reconnect
                  </button>
                )}
                {s.oauth &&
                  s.enabled &&
                  // A terminal pi doesn't tell whether it is signed in: both.
                  (data.exact
                    ? [s.state === 'needs-auth' ? 'login' : 'logout']
                    : ['login', 'logout']
                  ).map((op) => (
                    <button
                      key={op}
                      type="button"
                      className={cn(
                        buttonClass,
                        s.state === 'needs-auth' &&
                          'border-yellow text-yellow hover:bg-yellow hover:text-bg',
                      )}
                      title={
                        op === 'login'
                          ? 'opens the sign-in page on the machine; pi asks for its redirect URL if the browser is elsewhere'
                          : undefined
                      }
                      disabled={change.isPending}
                      onClick={() =>
                        change.mutate({
                          op: op as 'login' | 'logout',
                          server: s.name,
                        })
                      }
                    >
                      {op === 'login' ? 'sign in' : 'sign out'}
                    </button>
                  ))}
                {owner && (
                  <button
                    type="button"
                    className={`${buttonClass} ml-auto`}
                    disabled={change.isPending}
                    onClick={() =>
                      change.mutate({
                        op: 'enabled',
                        server: s.name,
                        enabled: !s.enabled,
                      })
                    }
                  >
                    {s.enabled ? 'turn off' : 'turn on'}
                  </button>
                )}
              </div>
            )}
          </PaneItem>
        );
      })}
      {data?.errors.map((e) => (
        <p
          key={e}
          className="px-(--pane-x) py-1.5 text-xs text-red border-b border-muted/30"
        >
          {e}
        </p>
      ))}
      {(change.error || output) && (
        <pre
          className={cn(
            'px-(--pane-x) py-2 whitespace-pre-wrap text-xs',
            change.error ? 'text-red' : 'text-muted',
          )}
        >
          {change.error?.message ?? output}
        </pre>
      )}
    </PaneSection>
  );
}
