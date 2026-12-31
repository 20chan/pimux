import { cn } from '@pi-aggregator/design';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Info as InfoIcon,
  LayoutGrid,
  ListOrdered,
  PanelRightClose,
  PanelRightOpen,
  Paperclip,
  Pin,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { moveSession, setMuteSubagents, setSessionInbox } from '#/lib/api';
import type { Prompt } from '#/lib/branch';
import type { Access, SessionState, SessionSummary } from '#/lib/dtos';
import { formatBytes, formatDateShortTime, homePath } from '#/lib/utils';
import { FolderInput } from '../FolderInput';
import { sessionQueryOptions, sessionWidgetsQueryOptions } from '../queries';
import { buttonClass, inputClass } from '../ui';
import { WidgetCard, WidgetsTab } from '../widgets';
import { ArtifactsPanel } from './ArtifactsPanel';
import { McpSection } from './McpSection';
import { NameEditor } from './NameEditor';
import { PromptList } from './PromptList';
import {
  ActionsSection,
  SessionControls,
  useSessionActions,
} from './SessionControls';

const TABS = ['prompts', 'files', 'widgets', 'info'] as const;
/** One of TABS, or `widget:<id>` for a widget pinned to the session. */
type Tab = string;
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
  /** Set where it is a pane beside the transcript: folds it to a strip. */
  onFold?: () => void;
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
      <span className="text-muted ml-1">({percent}%)</span>
      <div className="mt-1 h-1 bg-muted/25">
        <div
          className={percent >= 80 ? 'h-full bg-red/70' : 'h-full bg-muted'}
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
}

/** Who among the agents on the owner's machines may message this session (pimux_send). */
function InboxSetting({
  summary,
  base,
}: {
  summary: SessionSummary;
  base: string;
}) {
  const queryClient = useQueryClient();
  const change = useMutation({
    mutationFn: (inbox: 'open' | 'replies') => setSessionInbox(base, inbox),
    onSettled: () =>
      queryClient.invalidateQueries(
        sessionQueryOptions(summary.hostId, summary.id),
      ),
  });
  return (
    <>
      <select
        aria-label="messages from agents"
        className="max-w-full border border-muted bg-transparent text-base sm:text-sm"
        value={change.variables ?? summary.inbox ?? 'open'}
        disabled={change.isPending}
        onChange={(e) => change.mutate(e.target.value as 'open' | 'replies')}
      >
        <option value="open">any agent allowed on this machine</option>
        <option value="replies">only replies to its own messages</option>
      </select>
      {change.error && <div className="text-red">{change.error.message}</div>}
    </>
  );
}

function NotifySetting({
  summary,
  base,
}: {
  summary: SessionSummary;
  base: string;
}) {
  const queryClient = useQueryClient();
  const change = useMutation({
    mutationFn: (mute: boolean) => setMuteSubagents(base, mute),
    onSettled: () =>
      queryClient.invalidateQueries(
        sessionQueryOptions(summary.hostId, summary.id),
      ),
  });
  return (
    <>
      <select
        aria-label="notifications"
        className="max-w-full border border-muted bg-transparent text-base sm:text-sm"
        value={(change.variables ?? summary.muteSubagents) ? 'mute' : 'all'}
        disabled={change.isPending}
        onChange={(e) => change.mutate(e.target.value === 'mute')}
      >
        <option value="all">every run</option>
        <option value="mute">not for runs its subagents start</option>
      </select>
      {change.error && <div className="text-red">{change.error.message}</div>}
    </>
  );
}

/** Points a session at another folder on its machine (pi's session file and its folder for it). */
function MoveEditor({
  base,
  cwd,
  onDone,
}: {
  base: string;
  cwd: string;
  onDone: () => void;
}) {
  const [value, setValue] = useState(cwd);
  const queryClient = useQueryClient();
  const move = useMutation({
    mutationFn: () => moveSession(base, value.trim()),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['sessions'] });
      onDone();
    },
  });
  return (
    <form
      className="flex flex-row flex-wrap items-center gap-1 min-w-0 flex-1"
      onSubmit={(e) => {
        e.preventDefault();
        move.mutate();
      }}
    >
      <FolderInput
        className={`${inputClass} flex-1 min-w-40`}
        hostId={/\/hosts\/([^/]+)\//.exec(base)?.[1]}
        value={value}
        onChange={setValue}
        placeholder="~/repo/project"
        aria-label="new working directory"
        autoFocus
        onKeyDown={(e) => e.key === 'Escape' && onDone()}
      />
      <button
        type="submit"
        className={buttonClass}
        disabled={move.isPending || !value.trim() || value.trim() === cwd}
      >
        {move.isPending ? 'moving…' : 'move'}
      </button>
      <button type="button" className={buttonClass} onClick={onDone}>
        cancel
      </button>
      {move.error && (
        <span className="text-red text-sm w-full">{move.error.message}</span>
      )}
    </form>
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
  const [moving, setMoving] = useState(false);
  // A pi its daemon runs is stopped and started again for a move, so only while idle; a terminal one keeps the file open.
  const unmovable = !s.connected
    ? null
    : !state?.daemon
      ? 'pi runs this session in a terminal: close it there to move it'
      : s.live?.busy || s.live?.pending
        ? 'pi is working: move it once it is done'
        : null;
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
          <span className="text-muted">
            {s.connected ? 'unknown' : 'offline'}
          </span>
        )}
      </dd>
      <dt>host</dt>
      <dd>{summary.hostName}</dd>
      <dt>directory</dt>
      <dd>
        {moving ? (
          <MoveEditor
            base={base}
            cwd={homePath(s.cwd)}
            onDone={() => setMoving(false)}
          />
        ) : (
          <div className="flex flex-row items-baseline gap-2">
            <span className="break-all">{homePath(s.cwd)}</span>
            {access === 'owner' && !s.readOnly && (
              <button
                type="button"
                title={
                  unmovable ??
                  'its folder was moved or deleted: point the session at another one'
                }
                disabled={unmovable !== null}
                className="ml-auto shrink-0 text-muted underline cursor-pointer hover:text-fg disabled:opacity-50 disabled:cursor-default disabled:hover:text-muted"
                onClick={() => setMoving(true)}
              >
                move
              </button>
            )}
          </div>
        )}
      </dd>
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
      {!s.readOnly && access !== 'read' && summary.inbox && (
        <>
          <dt title="messages from agents on your other machines (pimux_send)">
            agents
          </dt>
          <dd>
            <InboxSetting summary={summary} base={base} />
          </dd>
        </>
      )}
      {!s.readOnly &&
        access === 'owner' &&
        summary.muteSubagents !== undefined && (
          <>
            <dt title="phone notifications when a run is done or fails; needing input always notifies">
              notify
            </dt>
            <dd>
              <NotifySetting summary={summary} base={base} />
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

function InfoActions({
  base,
  state,
  access,
}: Pick<SessionInspectorProps, 'base' | 'state' | 'access'>) {
  return (
    <div className="pt-2">
      <ActionsSection {...useSessionActions({ base, state, access })} />
    </div>
  );
}

/** Prompts, files and session info beside the transcript (xl), or in a drawer from ⋯. */
export function SessionInspector(props: SessionInspectorProps) {
  const [tab, setTab] = useState<Tab>(
    () => localStorage.getItem(TAB_KEY) ?? 'prompts',
  );
  const widgets = useQuery(sessionWidgetsQueryOptions(props.base));
  const pinned = (widgets.data ?? []).filter((w) => w.pinned);
  const tabs = [
    ...TABS.map((t) => ({ key: t as Tab, label: t as string })),
    ...pinned.map((w) => ({ key: `widget:${w.id}`, label: w.title ?? w.name })),
  ];
  // A saved tab may be a widget unpinned since (or not listed yet): show prompts meanwhile.
  const shown = tabs.some((t) => t.key === tab) ? tab : 'prompts';
  const pinnedId = shown.startsWith('widget:') ? shown.slice(7) : null;
  // Pinned widgets opened here stay loaded (hidden) while other tabs show: what's on their page isn't lost.
  const [opened, setOpened] = useState<string[]>([]);
  useEffect(() => {
    if (pinnedId && !opened.includes(pinnedId)) {
      setOpened([...opened, pinnedId]);
    }
  }, [pinnedId, opened]);
  const kept = [
    ...new Set([...opened, ...(pinnedId ? [pinnedId] : [])]),
  ].filter((id) => pinned.some((w) => w.id === id));
  const canDrive = props.access !== 'read';
  const pick = (next: Tab) => {
    localStorage.setItem(TAB_KEY, next);
    setTab(next);
  };
  return (
    <div className="flex flex-col min-h-0 h-full">
      <div
        className="h-9 shrink-0 flex flex-row overflow-x-auto text-sm [scrollbar-width:none]"
        role="tablist"
      >
        {tabs.map((t) => (
          <button
            key={t.key}
            title={t.key.startsWith('widget:') ? t.label : undefined}
            type="button"
            role="tab"
            aria-selected={shown === t.key}
            className={cn(
              'px-1.5 cursor-pointer whitespace-nowrap',
              // The built-in tabs keep their width; pinned widgets share what is left, their titles cut.
              t.key.startsWith('widget:')
                ? 'flex-1 min-w-12 max-w-40 truncate'
                : 'flex-1 shrink-0',
              shown === t.key
                ? 'text-fg shadow-[inset_0_-1px_0_var(--color-muted)]'
                : 'text-muted hover:text-fg',
            )}
            onClick={() => pick(t.key)}
          >
            {t.label}
          </button>
        ))}
        {props.onFold && (
          <button
            type="button"
            title="fold the details"
            aria-label="fold the details"
            className="w-9 shrink-0 grid place-items-center cursor-pointer text-muted hover:text-fg"
            onClick={props.onFold}
          >
            <PanelRightClose size={15} />
          </button>
        )}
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
      <div
        className={cn(
          'flex-1',
          pinnedId
            ? 'min-h-0'
            : shown === 'widgets'
              ? 'min-h-0 overflow-y-auto'
              : 'pt-1 overflow-y-auto',
        )}
      >
        {kept.map((id) => (
          <div key={id} className={id === pinnedId ? 'h-full' : 'hidden'}>
            <WidgetCard
              hostId={props.summary.hostId}
              widgetId={id}
              sessionBase={props.base}
              canDrive={canDrive}
              fill
            />
          </div>
        ))}
        {shown === 'widgets' && (
          <WidgetsTab
            hostId={props.summary.hostId}
            base={props.base}
            canDrive={canDrive}
          />
        )}
        {shown === 'prompts' && (
          <PromptList
            prompts={props.prompts}
            busy={props.busy}
            load={props.load}
            onPick={props.onClose}
          />
        )}
        {shown === 'files' && (
          <div className="px-(--pane-x) py-2">
            <ArtifactsPanel />
          </div>
        )}
        {shown === 'info' && (
          <>
            <Info {...props} />
            <InfoActions {...props} />
            {!(props.state ?? props.summary).readOnly && (
              <div className="pt-2">
                <McpSection
                  base={props.base}
                  access={props.access}
                  connected={Boolean(props.state?.connected)}
                />
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

const TAB_ICONS = {
  prompts: ListOrdered,
  files: Paperclip,
  widgets: LayoutGrid,
  info: InfoIcon,
} as const;

/** The details pane folded (as the navigator folds): unfold, and its tabs as icons that unfold onto one. */
export function FoldedInspector({
  base,
  onUnfold,
}: {
  base: string;
  onUnfold: () => void;
}) {
  const widgets = useQuery(sessionWidgetsQueryOptions(base));
  const pinned = (widgets.data ?? []).filter((w) => w.pinned);
  const open = (tab: Tab) => {
    localStorage.setItem(TAB_KEY, tab);
    onUnfold();
  };
  const icon =
    'h-9 shrink-0 grid place-items-center cursor-pointer text-muted hover:text-fg';
  return (
    <div className="h-full flex flex-col">
      <button
        type="button"
        title="unfold the details"
        aria-label="unfold the details"
        className={icon}
        onClick={onUnfold}
      >
        <PanelRightOpen size={15} />
      </button>
      {TABS.map((t) => {
        const Icon = TAB_ICONS[t];
        return (
          <button
            key={t}
            type="button"
            title={t}
            aria-label={t}
            className={icon}
            onClick={() => open(t)}
          >
            <Icon size={15} />
          </button>
        );
      })}
      {pinned.map((w) => (
        <button
          key={w.id}
          type="button"
          title={w.title ?? w.name}
          aria-label={w.title ?? w.name}
          className={icon}
          onClick={() => open(`widget:${w.id}`)}
        >
          <Pin size={14} />
        </button>
      ))}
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
