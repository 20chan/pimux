import { useState } from 'react';

const MIN = 180;
const MAX = 560;

/**
 * Width of a pane in px, remembered per pane: at most `max` px and `share` of the window (a pane showing wide widgets
 * goes further than the navigator).
 */
export function usePaneWidth(
  key: string,
  initial: number,
  { max = MAX, share = 0.5 }: { max?: number; share?: number } = {},
) {
  const storageKey = `agg-pane-${key}`;
  const clamp = (px: number) =>
    Math.round(Math.min(max, Math.max(MIN, px), window.innerWidth * share));
  const [width, setWidth] = useState(() => {
    const saved = Number(localStorage.getItem(storageKey));
    return saved ? clamp(saved) : initial;
  });
  const set = (px: number) => {
    const next = clamp(px);
    localStorage.setItem(storageKey, String(next));
    setWidth(next);
  };
  return [width, set, () => set(initial)] as const;
}

/**
 * The grid column between a left pane and the content: a visible line, dragged to resize the pane
 * (arrow keys too); a double click restores the default width.
 */
export function PaneDivider({
  label,
  width,
  onResize,
  onReset,
  invert = false,
  className = '',
}: {
  label: string;
  /** The pane is to the right of the divider: dragging right makes it narrower. */
  invert?: boolean;
  width: number;
  onResize: (px: number) => void;
  onReset: () => void;
  className?: string;
}) {
  const [dragging, setDragging] = useState(false);
  return (
    // biome-ignore lint/a11y/useSemanticElements: <hr> can't be focused or dragged
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={MIN}
      tabIndex={0}
      className={`group relative self-stretch w-(--layout-padding) cursor-col-resize touch-none select-none focus:outline-none ${className}`}
      onPointerDown={(e) => {
        if (e.button !== 0) {
          return;
        }
        e.preventDefault();
        const startX = e.clientX;
        const startWidth = width;
        const target = e.currentTarget;
        target.setPointerCapture(e.pointerId);
        setDragging(true);
        // The cursor stays a resize arrow even where the pointer outruns the divider.
        document.body.style.cursor = 'col-resize';
        const move = (m: PointerEvent) =>
          onResize(startWidth + (m.clientX - startX) * (invert ? -1 : 1));
        const up = () => {
          target.removeEventListener('pointermove', move);
          target.removeEventListener('pointerup', up);
          target.removeEventListener('pointercancel', up);
          document.body.style.cursor = '';
          setDragging(false);
        };
        target.addEventListener('pointermove', move);
        target.addEventListener('pointerup', up);
        target.addEventListener('pointercancel', up);
      }}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        const step = (e.shiftKey ? 64 : 16) * (invert ? -1 : 1);
        if (e.key === 'ArrowLeft') {
          onResize(width - step);
        } else if (e.key === 'ArrowRight') {
          onResize(width + step);
        } else {
          return;
        }
        e.preventDefault();
      }}
    >
      <div
        className={`absolute inset-y-0 ${invert ? 'right-0' : 'left-0'} ${
          dragging
            ? 'w-0.5 bg-fg'
            : 'w-px bg-muted group-hover:w-0.5 group-hover:bg-fg group-focus-visible:w-0.5 group-focus-visible:bg-fg'
        }`}
      />
    </div>
  );
}
