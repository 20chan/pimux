import { cn } from '@pi-aggregator/design';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react';

export interface FoldSection {
  id: string;
  /** What the header shows after its chevron. */
  header: ReactNode;
  body: ReactNode;
}

/**
 * Sections like a sidebar's: each folds under its header, the open ones share the height, and the line below one
 * resizes it against the next open one (a double click evens them out). The sizes are kept under `sizesKey`.
 */
export function FoldSections({
  sections,
  isOpen,
  toggle,
  sizesKey,
  label,
  plain,
}: {
  sections: FoldSection[];
  isOpen: (id: string) => boolean;
  toggle: (id: string) => void;
  sizesKey: string;
  /** What a divider resizes, for its label. */
  label: string;
  /** An open section's header without its tint (only the hover's). */
  plain?: boolean;
}) {
  const [sizes, setSizes] = useStored<Record<string, number>>(sizesKey, {});
  const nodes = useRef(new Map<string, HTMLElement>());
  const opened = sections.filter((s) => isOpen(s.id)).map((s) => s.id);
  // Sizes are flex weights; a drag first sets every open section's weight to its height in px, then moves px.
  const resize = (
    above: string,
    below: string,
    start: Record<string, number>,
    dy: number,
  ) => {
    const min = 96;
    const total = start[above] + start[below];
    const next = Math.min(total - min, Math.max(min, start[above] + dy));
    setSizes({ ...start, [above]: next, [below]: total - next });
  };
  const heights = () =>
    Object.fromEntries(
      opened.map((id) => [id, nodes.current.get(id)?.clientHeight ?? 200]),
    );

  return (
    <div className="h-full flex flex-col">
      {sections.map((s) => {
        const open = opened.includes(s.id);
        const next = opened[opened.indexOf(s.id) + 1];
        return (
          <Fragment key={s.id}>
            <section
              ref={(node) => {
                if (node) {
                  nodes.current.set(s.id, node);
                } else {
                  nodes.current.delete(s.id);
                }
              }}
              className={cn(
                'flex flex-col border-b border-muted/30',
                open ? 'min-h-24' : 'shrink-0',
              )}
              style={open ? { flex: `${sizes[s.id] ?? 1} 1 0` } : undefined}
            >
              <button
                type="button"
                aria-expanded={open}
                className={cn(
                  'h-7 shrink-0 w-full text-left px-(--pane-x) cursor-pointer flex flex-row items-center gap-1.5 text-sm',
                  open && !plain ? 'bg-fg/6' : 'hover:bg-fg/4',
                )}
                onClick={() => toggle(s.id)}
              >
                {open ? (
                  <ChevronDown size={13} className="shrink-0 text-muted" />
                ) : (
                  <ChevronRight size={13} className="shrink-0 text-muted" />
                )}
                {s.header}
              </button>
              {open && (
                <div className="flex-1 min-h-0 overflow-y-auto">{s.body}</div>
              )}
            </section>
            {open && next && (
              <SectionDivider
                label={label}
                onStart={heights}
                onDrag={(start, dy) => resize(s.id, next, start, dy)}
                onReset={() => setSizes({})}
              />
            )}
          </Fragment>
        );
      })}
    </div>
  );
}

/** The line between two open sections: drag it to share their height differently. */
function SectionDivider({
  label,
  onStart,
  onDrag,
  onReset,
}: {
  label: string;
  onStart: () => Record<string, number>;
  onDrag: (start: Record<string, number>, dy: number) => void;
  onReset: () => void;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: <hr> can't be dragged
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label={label}
      className="h-1.5 -my-[3px] relative z-10 shrink-0 cursor-row-resize touch-none hover:bg-muted/40 active:bg-muted/60"
      onPointerDown={(e) => {
        if (e.button !== 0) {
          return;
        }
        e.preventDefault();
        const target = e.currentTarget;
        // Captured, so the pointer stays ours over a widget's frame.
        target.setPointerCapture(e.pointerId);
        const startY = e.clientY;
        const start = onStart();
        document.body.style.cursor = 'row-resize';
        const move = (m: PointerEvent) => onDrag(start, m.clientY - startY);
        const up = () => {
          target.removeEventListener('pointermove', move);
          target.removeEventListener('pointerup', up);
          target.removeEventListener('pointercancel', up);
          document.body.style.cursor = '';
        };
        target.addEventListener('pointermove', move);
        target.addEventListener('pointerup', up);
        target.addEventListener('pointercancel', up);
      }}
      onDoubleClick={onReset}
    />
  );
}

/** State kept in localStorage under `key`. */
export function useStored<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? '') as T;
    } catch {
      return initial;
    }
  });
  useEffect(
    () => localStorage.setItem(key, JSON.stringify(value)),
    [key, value],
  );
  return [value, setValue] as const;
}
