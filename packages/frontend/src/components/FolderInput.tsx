import { cn } from '@pi-aggregator/design';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Folder } from 'lucide-react';
import {
  type InputHTMLAttributes,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { fetchDirs } from '#/lib/api';
import { matchValues } from '#/lib/completion';
import { inputClass } from './ui';

/** "~/repo/pimux/" → its name "pimux/" and the folder it is in, "~/repo/". */
function split(path: string) {
  const trimmed = path.replace(/\/$/, '');
  const at = trimmed.lastIndexOf('/');
  return {
    name: `${trimmed.slice(at + 1)}/`,
    parent: trimmed.slice(0, at + 1),
  };
}

/**
 * A folder on one machine, with the prompt box's completion list: that machine's own folders under what is typed
 * (its host daemon lists them, ranked by fzf), and with nothing typed yet, its recent ones. ↑/↓ pick, Enter or Tab
 * takes one (the list goes on with its subfolders), Esc closes it. Any path can still be typed.
 */
export function FolderInput({
  hostId,
  value,
  onChange,
  recent = [],
  className,
  onKeyDown,
  ...rest
}: {
  hostId: string | undefined;
  value: string;
  onChange: (value: string) => void;
  /** Folders of the machine's recent sessions, offered before anything is typed. */
  recent?: string[];
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  // Where the list goes: on top of the page (a popover or a scrolling pane would cut it), above the field when there
  // is more room there, below otherwise.
  const [place, setPlace] = useState<{
    left: number;
    width: number;
    top?: number;
    bottom?: number;
    maxHeight: number;
  } | null>(null);
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const dirs = useQuery({
    queryKey: ['dirs', hostId, value],
    queryFn: () => fetchDirs(hostId as string, value),
    enabled: Boolean(hostId),
    staleTime: 10_000,
    // The last answer stays while the next one comes: the list doesn't blink as one types.
    placeholderData: keepPreviousData,
  });
  const options = [
    ...new Set([
      ...(value.trim() === '' ? recent : []),
      ...(dirs.data?.dirs ?? []),
    ]),
  ].filter((d) => d !== value);
  // What fzf matched in each name, for the bold characters: what follows the last "/".
  const query = value.slice(value.lastIndexOf('/') + 1);
  const marks = new Map(
    matchValues(
      options.map((d) => split(d).name),
      query,
      (n) => n,
    ).map(({ item, positions }) => [item, positions]),
  );
  const shown = open && options.length > 0;
  const current = Math.min(index, options.length - 1);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new path starts at the first folder
  useEffect(() => setIndex(0), [value]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: keeps the selected folder in view as it moves
  useEffect(() => {
    list.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest' });
  }, [current]);
  useLayoutEffect(() => {
    if (!shown) {
      return;
    }
    const measure = () => {
      const box = field.current?.getBoundingClientRect();
      if (!box) {
        return;
      }
      const above = box.top - 8;
      const below = window.innerHeight - box.bottom - 8;
      // At least wide enough for a name and some of its folder, inside the window.
      const width = Math.min(Math.max(box.width, 256), window.innerWidth - 16);
      const left = Math.max(
        8,
        Math.min(box.left, window.innerWidth - width - 8),
      );
      setPlace(
        above >= below
          ? {
              left,
              width,
              bottom: window.innerHeight - box.top + 4,
              maxHeight: Math.min(256, above),
            }
          : {
              left,
              width,
              top: box.bottom + 4,
              maxHeight: Math.min(256, below),
            },
      );
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [shown]);
  const pick = (folder: string) => {
    onChange(folder);
    setIndex(0);
    setOpen(true);
  };

  return (
    <div className="relative flex-1 min-w-48">
      {shown &&
        place &&
        createPortal(
          <div
            ref={list}
            id={listId}
            role="listbox"
            aria-label="folders"
            style={place}
            // Drawn on top of the page, outside a popover the field is in: a click here must not close it.
            onPointerDown={(e) => e.stopPropagation()}
            className="fixed overflow-y-auto bg-bg border border-muted/60 z-200 text-sm"
          >
            {options.map((folder, i) => {
              const { name, parent } = split(folder);
              return (
                <div
                  key={folder}
                  role="option"
                  tabIndex={-1}
                  aria-selected={i === current}
                  className={cn(
                    'px-2 h-7 flex flex-row items-center gap-2 cursor-pointer',
                    i === current ? 'bg-fg/10' : 'hover:bg-fg/5',
                  )}
                  // Keeps the field focused; the pick happens on the click.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(folder)}
                  onKeyDown={(e) => e.key === 'Enter' && pick(folder)}
                >
                  <Folder size={13} className="shrink-0 text-muted" />
                  <span className="shrink-0">
                    <Marked text={name} marks={marks.get(name)} />
                  </span>
                  <span className="truncate text-muted">{parent}</span>
                </div>
              );
            })}
          </div>,
          document.body,
        )}
      <input
        ref={field}
        className={cn(className ?? inputClass, 'w-full')}
        value={value}
        role="combobox"
        aria-expanded={shown}
        aria-controls={listId}
        aria-autocomplete="list"
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (shown) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              const step = e.key === 'ArrowDown' ? 1 : -1;
              setIndex((current + step + options.length) % options.length);
              return;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
              e.preventDefault();
              pick(options[current]);
              return;
            }
            if (e.key === 'Escape') {
              // Closes the list, not the form around it.
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
              return;
            }
          }
          onKeyDown?.(e);
        }}
        {...rest}
      />
    </div>
  );
}

/** Text with the characters at `marks` in bold, as the prompt box shows fzf's matches. */
function Marked({ text, marks }: { text: string; marks?: Set<number> }) {
  if (!marks?.size) {
    return text;
  }
  return [...text].map((ch, i) =>
    marks.has(i) ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: one character per position, never reordered
      <b key={i} className="text-fg font-bold">
        {ch}
      </b>
    ) : (
      ch
    ),
  );
}
