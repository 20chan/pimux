import { useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useEffect, useMemo, useState } from 'react';
import { PaneDivider, usePaneWidth } from '#/components/PaneDivider';
import { sessionQueryOptions } from '#/components/queries';
import {
  AccessContext,
  Composer,
  FoldedInspector,
  ForkContext,
  InspectorDrawer,
  SessionBaseContext,
  SessionHeader,
  SessionInspector,
  Transcript,
  UiDialog,
  useActiveBranch,
  useSessionStream,
  useWarmUp,
  WorkingBar,
} from '#/components/session';
import { sessionPath } from '#/lib/api';
import { allPrompts } from '#/lib/branch';
import { messageText, promptHistory } from '#/lib/history';
import { sessionLabel } from '#/lib/utils';

const FOLDED_KEY = 'agg-inspector-folded';

export const Route = createFileRoute('/s/$hostId/$sessionId')({
  component: RouteComponent,
  loader: ({ context, params }) =>
    context.queryClient.ensureQueryData(
      sessionQueryOptions(params.hostId, params.sessionId),
    ),
});

function RouteComponent() {
  const { hostId, sessionId } = Route.useParams();
  const { data: summary } = useSuspenseQuery(
    sessionQueryOptions(hostId, sessionId),
  );
  const stream = useSessionStream(hostId, sessionId);
  const base = sessionPath(hostId, sessionId);
  const canDrive = summary.access !== 'read';
  // Wide enough for a wide widget pinned there; the transcript keeps the rest.
  const [inspectorWidth, setInspectorWidth, resetInspectorWidth] = usePaneWidth(
    'inspector',
    340,
    { max: Number.POSITIVE_INFINITY, share: 0.65 },
  );
  const [drawer, setDrawer] = useState(false);
  // Kept in this browser, as the navigator's fold is.
  const [folded, setFolded] = useState(
    () => localStorage.getItem(FOLDED_KEY) === '1',
  );
  const fold = (next: boolean) => {
    if (next) {
      localStorage.setItem(FOLDED_KEY, '1');
    } else {
      localStorage.removeItem(FOLDED_KEY);
    }
    setFolded(next);
  };
  const forkable = canDrive && stream.state?.daemon && stream.state.connected;
  const starting = useWarmUp(base, stream.state, canDrive);
  const branch = useActiveBranch(stream);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the stream mutates; version marks changes
  const prompts = useMemo(
    () => allPrompts(branch, stream.prompts.values(), stream.entries),
    [branch, stream.version],
  );
  // Every prompt of the session, loaded or not, as typed: Up and Down in the composer go through them.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the stream mutates; version marks changes
  const history = useMemo(
    () =>
      promptHistory(
        [...stream.prompts.values()]
          .sort((a, b) => a.seq - b.seq)
          .map((r) => messageText(r.entry.message?.content)),
      ),
    [stream.version],
  );
  const loadPrompt = async (entryId: string) => {
    const row = stream.prompts.get(entryId);
    if (row) {
      await stream.loadFrom(row.seq);
    }
  };
  const busy = Boolean(stream.state?.live?.busy);
  const ask = stream.state?.live?.ask;
  const label = sessionLabel(stream.state ?? summary);
  useEffect(() => {
    document.title = `${busy ? '● ' : ''}${label} - pimux`;
    return () => {
      document.title = 'pimux';
    };
  }, [busy, label]);

  const inspector = {
    summary,
    state: stream.state,
    base,
    access: summary.access,
    prompts,
    busy,
    load: loadPrompt,
  };

  return (
    <SessionBaseContext value={base}>
      <AccessContext value={summary.access}>
        <ForkContext value={forkable ? hostId : null}>
          <div
            style={
              {
                '--inspector-width': folded ? '2.5rem' : `${inspectorWidth}px`,
              } as React.CSSProperties
            }
            className="xl:grid xl:grid-cols-[minmax(0,1fr)_auto_var(--inspector-width)]"
          >
            <div className="flex flex-col min-h-[calc(100dvh-var(--header-height))] min-w-0 px-(--pane-x)">
              <SessionHeader
                summary={summary}
                state={stream.state}
                open={stream.open}
                starting={starting}
                onInspect={() => setDrawer(true)}
              />
              <div className="flex-1">
                <Transcript stream={stream} branch={branch} prompts={prompts} />
              </div>
              <div
                data-composer
                className="sticky bottom-0 bg-bg pb-[env(safe-area-inset-bottom)] z-10"
              >
                {/* Who can answer has the question's own line (AskPanel). */}
                <WorkingBar
                  busy={busy && !(ask && canDrive)}
                  since={ask?.at ?? prompts.at(-1)?.startedAt}
                  waiting={ask && 'waiting for an answer'}
                />
                {canDrive && stream.state?.uiRequest && (
                  <UiDialog
                    key={stream.state.uiRequest.id}
                    request={stream.state.uiRequest}
                  />
                )}
                <Composer
                  key={base}
                  base={base}
                  state={stream.state}
                  access={summary.access}
                  history={history}
                />
              </div>
            </div>
            {folded ? (
              // The divider's line, without resizing: a folded pane has one width.
              <div className="max-xl:hidden w-(--layout-padding) border-r border-muted" />
            ) : (
              <PaneDivider
                label="resize details"
                width={inspectorWidth}
                onResize={setInspectorWidth}
                onReset={resetInspectorWidth}
                invert
                className="max-xl:hidden"
              />
            )}
            <aside className="max-xl:hidden">
              <div className="sticky top-(--header-height) h-[calc(100dvh-var(--header-height))]">
                {folded ? (
                  <FoldedInspector base={base} onUnfold={() => fold(false)} />
                ) : (
                  // Its own per session: a pane kept across sessions would keep the last one's scroll and state.
                  <SessionInspector
                    key={base}
                    {...inspector}
                    onFold={() => fold(true)}
                  />
                )}
              </div>
            </aside>
          </div>
          {drawer && (
            <InspectorDrawer
              key={base}
              {...inspector}
              onClose={() => setDrawer(false)}
            />
          )}
        </ForkContext>
      </AccessContext>
    </SessionBaseContext>
  );
}
