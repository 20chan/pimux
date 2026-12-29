import { useMutation } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { spawnSession, waitForSession } from '#/lib/api';
import type { HostSummary } from '#/lib/dtos';
import { FolderInput } from '../FolderInput';
import { Popover } from '../Popover';
import { buttonClass, inputClass } from '../ui';

/** Starts a headless pi through a host daemon; hidden when none of your hosts runs one. */
export function NewSessionButton({
  hosts,
  recentCwds,
  label = '+ new session',
  buttonClassName = `${buttonClass} font-bold`,
  above,
}: {
  hosts: HostSummary[];
  /** Folders of recent sessions, per machine. */
  recentCwds: Record<string, string[]>;
  label?: React.ReactNode;
  buttonClassName?: string;
  above?: boolean;
}) {
  const daemons = hosts.filter((h) => h.daemon && h.access === 'owner');
  const [hostId, setHostId] = useState(daemons[0]?.id ?? '');
  const [cwd, setCwd] = useState('');
  const folderId = useId();
  const navigate = useNavigate();
  const start = useMutation({
    mutationFn: async () => {
      const id = hostId || daemons[0].id;
      const { sessionId } = await spawnSession(id, { cwd: cwd.trim() });
      await waitForSession(id, sessionId);
      await navigate({
        to: '/s/$hostId/$sessionId',
        params: { hostId: id, sessionId },
      });
    },
  });

  if (daemons.length === 0) {
    return null;
  }
  return (
    <Popover buttonClassName={buttonClassName} label={label} above={above}>
      {() => (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (cwd.trim()) {
              start.mutate();
            }
          }}
        >
          <label className="flex flex-row gap-2 items-center">
            <span className="text-muted w-12 shrink-0">host</span>
            <select
              className={`${inputClass} flex-1`}
              value={hostId}
              onChange={(e) => setHostId(e.target.value)}
            >
              {daemons.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name}
                </option>
              ))}
            </select>
          </label>
          <label
            htmlFor={folderId}
            className="flex flex-row gap-2 items-center"
          >
            <span className="text-muted w-12 shrink-0">dir</span>
            <FolderInput
              className={`${inputClass} flex-1`}
              hostId={hostId || daemons[0]?.id}
              value={cwd}
              onChange={setCwd}
              recent={recentCwds[hostId || daemons[0]?.id] ?? []}
              placeholder="~/repo/project"
              id={folderId}
            />
          </label>
          <button
            type="submit"
            className={buttonClass}
            disabled={start.isPending}
          >
            {start.isPending ? 'starting…' : 'start'}
          </button>
          {start.error && (
            <span className="text-red ml-2">{start.error.message}</span>
          )}
        </form>
      )}
    </Popover>
  );
}
