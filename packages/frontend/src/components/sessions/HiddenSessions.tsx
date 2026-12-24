import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { fetchHidden, sessionPath, setHidden } from '#/lib/api';
import { formatDateShortTime } from '#/lib/utils';

/** The caller's hidden sessions, at the bottom of the filter panel, to show them again. */
export function HiddenSessions() {
  const queryClient = useQueryClient();
  const hidden = useQuery({ queryKey: ['hidden'], queryFn: fetchHidden });
  const [open, setOpen] = useState(false);
  const unhide = useMutation({
    mutationFn: ({ hostId, id }: { hostId: string; id: string }) =>
      setHidden(sessionPath(hostId, id), false),
    onSuccess: (_, { hostId }) =>
      Promise.all(
        [['sessions'], ['resumable', hostId], ['hidden']].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      ),
  });
  const list = hidden.data ?? [];
  if (list.length === 0) {
    return null;
  }
  return (
    <div className="px-(--layout-padding) pt-3 text-sm">
      <button
        type="button"
        aria-expanded={open}
        className="w-full flex flex-row text-left cursor-pointer text-muted hover:text-fg"
        onClick={() => setOpen(!open)}
      >
        <span>Hidden sessions</span>
        <span className="ml-auto">{list.length}</span>
      </button>
      {open && (
        <ul className="mt-1">
          {list.map((h) => (
            <li
              key={h.id}
              className="flex flex-row items-baseline gap-2 py-0.5"
            >
              <span className="flex-1 min-w-0">
                <span className="block truncate">{h.title ?? h.id}</span>
                <span className="block text-xs text-muted truncate">
                  {h.hostName}, hidden {formatDateShortTime(h.hiddenAt)}
                </span>
              </span>
              <button
                type="button"
                className="shrink-0 text-xs text-muted underline cursor-pointer hover:text-fg"
                disabled={unhide.isPending}
                onClick={() => unhide.mutate({ hostId: h.hostId, id: h.id })}
              >
                unhide
              </button>
            </li>
          ))}
        </ul>
      )}
      {unhide.error && (
        <div className="text-red text-xs">{unhide.error.message}</div>
      )}
    </div>
  );
}
