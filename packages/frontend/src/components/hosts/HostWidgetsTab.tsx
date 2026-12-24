import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { changeWidgetState, setWidgetEnabled } from '#/lib/api';
import type { HostSummary, WidgetSummary } from '#/lib/dtos';
import { formatAgo, homePath } from '#/lib/utils';
import { hostWidgetsQueryOptions, widgetQueryOptions } from '../queries';
import { buttonClass, dangerButtonClass } from '../ui';
import { PaneItem, PaneSection } from './PaneSection';

// Built-in first, then the machine's own, then each project's.
const groupOf = (w: WidgetSummary) =>
  w.scope === 'builtin'
    ? 'built-in'
    : w.scope === 'global'
      ? 'global'
      : homePath(w.folder?.replace(/\/\.pi\/widgets\/[^/]+$/, '') ?? 'project');

/** A machine's widgets to manage: on or off, their shared state and who has them open. */
export function HostWidgetsTab({ host }: { host: HostSummary }) {
  const widgets = useQuery(hostWidgetsQueryOptions(host.id));
  const [open, setOpen] = useState<string | null>(null);
  const groups = new Map<string, WidgetSummary[]>();
  for (const w of widgets.data ?? []) {
    groups.set(groupOf(w), [...(groups.get(groupOf(w)) ?? []), w]);
  }
  const order = [...groups.keys()].sort(
    (a, b) =>
      Number(b === 'built-in') - Number(a === 'built-in') ||
      Number(b === 'global') - Number(a === 'global') ||
      a.localeCompare(b),
  );
  if (widgets.error) {
    return (
      <p className="px-(--pane-x) py-2 text-sm text-red">
        {widgets.error.message}
      </p>
    );
  }
  if (widgets.data?.length === 0) {
    return (
      <p className="px-(--pane-x) py-2 text-sm text-muted">
        No widgets on this machine yet.
      </p>
    );
  }
  return (
    <div className="pt-1">
      {order.map((group) => (
        <PaneSection
          key={group}
          title={group}
          count={groups.get(group)?.length}
        >
          {groups.get(group)?.map((w) => (
            <PaneItem
              key={w.id}
              title={
                <span className={w.enabled ? undefined : 'text-muted'}>
                  {w.title ?? w.name}
                </span>
              }
              side={formatAgo(w.updatedAt)}
              sub={`${w.name}, ${w.enabled ? 'on' : 'off'}`}
              open={open === w.id}
              onToggle={() => setOpen(open === w.id ? null : w.id)}
            >
              <WidgetDetails host={host} widget={w} />
            </PaneItem>
          ))}
        </PaneSection>
      ))}
    </div>
  );
}

function WidgetDetails({
  host,
  widget,
}: {
  host: HostSummary;
  widget: WidgetSummary;
}) {
  const queryClient = useQueryClient();
  const detail = useQuery(widgetQueryOptions(host.id, widget.id));
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ['widgets'] });
  const enable = useMutation({
    mutationFn: () => setWidgetEnabled(host.id, widget.id, !widget.enabled),
    onSettled: refresh,
  });
  const clear = useMutation({
    mutationFn: (keys: string[]) =>
      changeWidgetState(
        host.id,
        widget.id,
        keys.map((k) => ['d', [k]]),
      ),
    onSettled: refresh,
  });
  const d = detail.data;
  const keys = Object.keys(d?.state ?? {});
  const people = [...new Set(d?.people.map((p) => p.name) ?? [])];
  const error = detail.error ?? enable.error ?? clear.error;
  return (
    <div className="space-y-2 text-sm">
      {widget.description && <p className="text-muted">{widget.description}</p>}
      <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-1 items-baseline [&>dt]:text-muted [&>dd]:min-w-0">
        {widget.folder && (
          <>
            <dt>folder</dt>
            <dd className="break-all">{widget.folder}</dd>
          </>
        )}
        <dt>open by</dt>
        <dd>
          {people.length ? (
            people.join(', ')
          ) : (
            <span className="text-muted">nobody</span>
          )}
        </dd>
        <dt>state</dt>
        <dd>
          {d ? (
            keys.length ? (
              `${keys.length} ${keys.length === 1 ? 'key' : 'keys'}, revision ${d.revision}`
            ) : (
              <span className="text-muted">empty</span>
            )
          ) : (
            '…'
          )}
        </dd>
      </dl>
      <div className="flex flex-row flex-wrap items-center gap-1">
        {host.access === 'owner' && (
          <button
            type="button"
            className={buttonClass}
            title="off: left out of every session's widgets on this machine"
            disabled={enable.isPending}
            onClick={() => enable.mutate()}
          >
            {widget.enabled ? 'turn off' : 'turn on'}
          </button>
        )}
        {host.access !== 'read' && keys.length > 0 && (
          <button
            type="button"
            className={`${dangerButtonClass} ml-auto`}
            disabled={clear.isPending}
            onClick={() => {
              if (
                confirm(
                  `Clear the shared state of ${widget.title ?? widget.name}? Everyone with it open sees it empty.`,
                )
              ) {
                clear.mutate(keys);
              }
            }}
          >
            clear state
          </button>
        )}
      </div>
      {error && <p className="text-red">{error.message}</p>}
    </div>
  );
}
