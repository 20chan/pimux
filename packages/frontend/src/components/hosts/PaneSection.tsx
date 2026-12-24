import { cn } from '@pi-aggregator/design';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';

/** Small actions in a section's header, like a session's "rename". */
export const linkAction =
  'text-muted underline cursor-pointer hover:text-fg disabled:opacity-50 disabled:cursor-default';

/** A titled part of a machine tab: a muted header with its actions, then its items split by lines. */
export function PaneSection({
  title,
  count,
  actions,
  children,
}: {
  title: string;
  count?: number;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="pb-4">
      <div className="h-8 flex flex-row items-center gap-1.5 px-(--pane-x) text-xs text-muted">
        <span>{title}</span>
        {count !== undefined && <span className="tabular-nums">{count}</span>}
        {actions && (
          <span className="ml-auto flex flex-row gap-3">{actions}</span>
        )}
      </div>
      <div className="border-t border-muted/30">{children}</div>
    </section>
  );
}

/** One line of a section (and its second, muted); a click opens what can be done with it below. */
export function PaneItem({
  title,
  side,
  sub,
  open,
  onToggle,
  action,
  children,
}: {
  title: ReactNode;
  side?: ReactNode;
  sub?: ReactNode;
  open?: boolean;
  onToggle?: () => void;
  /** A button beside the row, there without opening it. */
  action?: ReactNode;
  children?: ReactNode;
}) {
  const body = (
    <>
      <div className="flex flex-row items-baseline gap-2 min-w-0">
        {onToggle &&
          (open ? (
            <ChevronDown
              size={12}
              className="shrink-0 self-center text-muted"
            />
          ) : (
            <ChevronRight
              size={12}
              className="shrink-0 self-center text-muted"
            />
          ))}
        <span className="truncate">{title}</span>
        {side && (
          <span className="ml-auto shrink-0 text-xs text-muted">{side}</span>
        )}
      </div>
      {sub && (
        <div className={cn('text-xs text-muted truncate', onToggle && 'pl-5')}>
          {sub}
        </div>
      )}
    </>
  );
  return (
    <div className="border-b border-muted/30 text-sm">
      <div className="flex flex-row items-center gap-2 pr-(--pane-x)">
        {onToggle ? (
          <button
            type="button"
            aria-expanded={open}
            className="flex-1 min-w-0 text-left pl-(--pane-x) py-1.5 cursor-pointer"
            onClick={onToggle}
          >
            {body}
          </button>
        ) : (
          <div className="flex-1 min-w-0 pl-(--pane-x) py-1.5">{body}</div>
        )}
        {action}
      </div>
      {open && children && (
        <div className="pl-[calc(var(--pane-x)+1.25rem)] pr-(--pane-x) pb-2">
          {children}
        </div>
      )}
    </div>
  );
}
