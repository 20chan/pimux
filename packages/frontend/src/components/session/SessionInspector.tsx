import { cn } from '@pi-aggregator/design';
import { X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Prompt } from '#/lib/branch';
import type { Access, SessionState, SessionSummary } from '#/lib/dtos';
import { formatBytes, formatDateShortTime, homePath } from '#/lib/utils';
import { ArtifactsPanel } from './ArtifactsPanel';
import { NameEditor } from './NameEditor';
import { PromptList } from './PromptList';
import { SessionControls } from './SessionControls';

const TABS = ['prompts', 'files', 'info'] as const;
type Tab = (typeof TABS)[number];
const TAB_KEY = 'agg-inspector-tab';

export interface SessionInspectorProps {
  summary: SessionSummary;
  state: SessionState | null;
  base: string;
  access: Access;
  prompts: Prompt[];
  busy: boolean;
  load: (entryId: string) => Promise<void>;
  /** Set where the inspector is a drawer: picking a prompt closes it. */
  onClose?: () => void;
}

const kilo = (n: number) =>
  n >= 1000 ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k` : String(n);

/** "42.1k / 200k · 21%" with a thin bar; tokens are unknown right after a compaction. */
function ContextUse({
  tokens,
  window,
}: {
  tokens: number | null;
  window: number;
}) {
  if (tokens === null) {
    return (
      <span className="text-muted">? / {kilo(window)} (after compaction)</span>
    );
  }
  const percent = Math.min(100, Math.round((tokens / window) * 100));
  return (
    <div>
      {kilo(tokens)} / {kilo(window)}{' '}
      <span className="text-muted">· {percent}%</span>
      <div className="mt-1 h-1 bg-muted/25">
        <div
          className={percent >= 80 ? 'h-full bg-red/70' : 'h-full bg-muted'}
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
}

function Info({
  summary,
  state,
  base,
  access,
}: Pick<SessionInspectorProps, 'summary' | 'state' | 'base' | 'access'>) {
  const s = state ?? summary;
  const waiting = s.live?.waitingUi;
  const context = s.live?.context;
  const [renaming, setRenaming] = useState(false);
  return (
    <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-2 items-baseline px-(--pane-x) py-2 text-sm [&>dt]:text-muted [&>dd]:min-w-0">
      <dt>name</dt>
      <dd>
        {renaming ? (
          <NameEditor
            base={base}
            name={s.name ?? ''}
            onDone={() => setRenaming(false)}
          />
        ) : (
          <div className="flex flex-row items-baseline gap-2">
            <span className={s.name ? 'break-words' : 'text-muted'}>
              {s.name ?? 'first prompt (not named)'}
            </span>
            {access !== 'read' && (
              <button
                type="button"
                title="same as /name in pi"
                className="ml-auto shrink-0 text-muted underline cursor-pointer hover:text-fg"
                onClick={() => setRenaming(true)}
              >
                rename
              </button>
            )}
          </div>
        )}
      </dd>
      <dt>context</dt>
      <dd>
        {context ? (
          <ContextUse tokens={context.tokens} window={context.window} />
        ) : (
          <span className="text-muted">{s.connected ? '—' : 'offline'}</span>
        )}
      </dd>
      <dt>host</dt>
      <dd>{summary.hostName}</dd>
      <dt>directory</dt>
      <dd className="break-all">{homePath(s.cwd)}</dd>
      {summary.createdAt && (
        <>
          <dt>started</dt>
          <dd>{formatDateShortTime(summary.createdAt)}</dd>
        </>
      )}
      {summary.bytes !== undefined && (
        <>
          <dt>storage</dt>
          <dd title="on the server: transcript, images and files, with subagents">
            {formatBytes(summary.bytes)}
          </dd>
        </>
      )}
      {s.readOnly && (
        <>
          <dt>access</dt>
          <dd>read-only (subagent)</dd>
        </>
      )}
      {waiting && !s.uiRequest && (
        <>
          <dt>waiting</dt>
          <dd className="text-yellow">
            for input on the host terminal
            {waiting.title ? `: ${waiting.title}` : ''}
          </dd>
        </>
      )}
      <SessionControls base={base} state={state} access={access} />
    </dl>
  );
}

/** Prompts, files and session info beside the transcript (xl), or in a drawer from ⋯. */
export function SessionInspector(props: SessionInspectorProps) {
  const [tab, setTab] = useState<Tab>(() => {
    const saved = localStorage.getItem(TAB_KEY);
    return TABS.includes(saved as Tab) ? (saved as Tab) : 'prompts';
  });
  const pick = (next: Tab) => {
    localStorage.setItem(TAB_KEY, next);
    setTab(next);
  };
  return (
    <div className="flex flex-col min-h-0 h-full">
      <div className="h-9 shrink-0 grid grid-cols-3 text-sm" role="tablist">
        {TABS.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            className={cn(
              'cursor-pointer',
              tab === t
                ? 'text-fg shadow-[inset_0_-1px_0_var(--color-muted)]'
                : 'text-muted hover:text-fg',
            )}
            onClick={() => pick(t)}
          >
            {t}
          </button>
        ))}
        {props.onClose && (
          <button
            type="button"
            aria-label="close details"
            className="absolute right-0 top-0 size-9 flex items-center justify-center cursor-pointer text-muted hover:text-fg"
            onClick={props.onClose}
          >
            <X size={18} />
          </button>
        )}
      </div>
      <div className="flex-1 overflow-y-auto pt-1">
        {tab === 'prompts' && (
          <PromptList
            prompts={props.prompts}
            busy={props.busy}
            load={props.load}
            onPick={props.onClose}
          />
        )}
        {tab === 'files' && (
          <div className="px-(--pane-x) py-2">
            <ArtifactsPanel
              canFetch={
                props.access === 'owner' && Boolean(props.state?.connected)
              }
            />
          </div>
        )}
        {tab === 'info' && <Info {...props} />}
      </div>
    </div>
  );
}

/** Below xl: the inspector slides in from the right (full screen on phones). */
export function InspectorDrawer(
  props: SessionInspectorProps & { onClose: () => void },
) {
  const { onClose } = props;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return createPortal(
    <div className="xl:hidden [--pane-x:var(--layout-padding)]">
      <button
        type="button"
        aria-hidden="true"
        tabIndex={-1}
        className="fixed inset-0 z-80 bg-fg/30 cursor-default"
        onClick={onClose}
      />
      <div className="fixed inset-y-0 right-0 z-90 w-full sm:w-96 bg-bg sm:border-l sm:border-muted pb-[env(safe-area-inset-bottom)] [&_[role=tablist]]:pr-9 [&_[role=tablist]]:relative">
        <SessionInspector {...props} />
      </div>
    </div>,
    document.body,
  );
}
