import { Link } from '@tanstack/react-router';
import { ChevronLeft, Ellipsis, WifiOff } from 'lucide-react';
import type { SessionState, SessionSummary } from '#/lib/dtos';
import { statusOf } from '#/lib/sessionRows';
import { homePath, sessionLabel } from '#/lib/utils';
import { StatusDot } from '../StatusDot';

/**
 * Sticky at the top of the session: name and status, then where it runs (muted) and its model and thinking level.
 * Phones: back and the inspector (⋯) on either side, as 40px touch targets.
 */
export function SessionHeader({
  summary,
  state,
  open,
  starting,
  onInspect,
}: {
  summary: SessionSummary;
  state: SessionState | null;
  open: boolean;
  /** pi is being started on it (opened while offline). */
  starting?: boolean;
  /** Opens the inspector where it isn't docked (below xl). */
  onInspect: () => void;
}) {
  const s = state ?? summary;
  const waiting = s.live?.waitingUi;

  return (
    <div
      data-session-bar
      className="sticky top-(--header-height) z-30 h-(--session-bar-height) bg-bg border-b border-muted/40 max-lg:border-fg flex flex-row items-center gap-1 min-w-0"
    >
      <Link
        to="/"
        aria-label="back to sessions"
        className="lg:hidden -ml-2 size-10 shrink-0 flex items-center justify-center"
      >
        <ChevronLeft className="size-5.5" />
      </Link>
      <div className="flex-1 min-w-0">
        <div className="flex flex-row items-center gap-2 min-w-0">
          <span
            className="shrink-0 flex"
            title={
              waiting
                ? `waiting for input on the host: ${waiting.title ?? ''}`
                : statusOf(s)
            }
          >
            <StatusDot status={statusOf(s)} />
          </span>
          <span className="font-bold truncate min-w-0" title={sessionLabel(s)}>
            {sessionLabel(s)}
          </span>
          {starting && (
            <span className="shrink-0 text-muted text-xs">starting pi…</span>
          )}
          {!open && (
            <span title="reconnecting" className="shrink-0 text-muted">
              <WifiOff size={14} />
            </span>
          )}
        </div>
        <div className="flex flex-row items-baseline gap-3 text-xs text-muted min-w-0 whitespace-nowrap">
          <span className="truncate min-w-0" title={s.cwd}>
            {summary.hostName} · {homePath(s.cwd)}
            {s.branch && ` (${s.branch})`}
          </span>
          {s.model && (
            <span
              className="ml-auto shrink-0 text-fg"
              title={`${s.model}${s.thinking ? ` · thinking ${s.thinking}` : ''}${s.live?.fast ? ' · fast mode' : ''}`}
            >
              {s.model.slice(s.model.indexOf('/') + 1)}
              {s.thinking && s.thinking !== 'off' && (
                <>
                  <span className="text-muted"> · </span>
                  {s.thinking}
                </>
              )}
              {s.live?.fast && (
                <>
                  <span className="text-muted"> · </span>
                  <span className="text-yellow">fast</span>
                </>
              )}
            </span>
          )}
        </div>
      </div>
      <button
        type="button"
        aria-label="session details"
        className="xl:hidden -mr-2 size-10 shrink-0 flex items-center justify-center cursor-pointer"
        onClick={onInspect}
      >
        <Ellipsis className="size-5.5" />
      </button>
    </div>
  );
}
