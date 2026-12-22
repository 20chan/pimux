import { cn } from '@pi-aggregator/design';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';

const LINES = 6;

/** A prompt taller than LINES lines shows folded, fading out, with a button to unfold it. */
export function FoldedPrompt({ children }: { children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  const [tall, setTall] = useState(false);
  const [open, setOpen] = useState(false);
  // Measured while folded only: unfolded, nothing overflows, and the button must stay.
  useLayoutEffect(() => {
    const el = body.current;
    if (!el || open) {
      return;
    }
    const check = () => setTall(el.scrollHeight > el.clientHeight + 1);
    const observer = new ResizeObserver(check);
    observer.observe(el);
    check();
    return () => observer.disconnect();
  }, [open]);
  const folded = tall && !open;
  return (
    <>
      <div
        ref={body}
        className={cn(
          !open && 'overflow-hidden',
          folded &&
            '[mask-image:linear-gradient(to_bottom,black_60%,transparent)]',
        )}
        style={open ? undefined : { maxHeight: `${LINES}lh` }}
      >
        {children}
      </div>
      {tall && (
        <button
          type="button"
          aria-expanded={open}
          className="mt-1 flex flex-row items-center gap-1 text-xs text-muted hover:text-fg cursor-pointer"
          onClick={() => setOpen(!open)}
        >
          {open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          {open ? 'fold' : 'show all'}
        </button>
      )}
    </>
  );
}
