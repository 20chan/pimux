import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { fetchAudit, fetchShares, shareHost, unshareHost } from '#/lib/api';
import { formatAgo } from '#/lib/utils';
import { Popover } from '../Popover';
import { buttonClass, dangerButtonClass, inputClass } from '../ui';
import { PaneItem, PaneSection } from './PaneSection';

const LEVELS = [
  { value: 'read', label: 'watch' },
  { value: 'drive', label: 'watch + prompt' },
];
const levelLabel = (level: string) =>
  LEVELS.find((l) => l.value === level)?.label ?? level;

const ACTIVITY_SHOWN = 30;

/** Who else sees this machine, and what was done on it. Owner only. */
export function HostSharing({ hostId }: { hostId: string }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState<string | null>(null);
  const shares = useQuery({
    queryKey: ['shares', hostId],
    queryFn: () => fetchShares(hostId),
  });
  const audit = useQuery({
    queryKey: ['audit', hostId],
    queryFn: () => fetchAudit(hostId),
  });
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['shares', hostId] });
    void queryClient.invalidateQueries({ queryKey: ['audit', hostId] });
  };
  const share = useMutation({
    mutationFn: (body: { email: string; level: string }) =>
      shareHost(hostId, body.email, body.level),
    onSuccess: refresh,
  });
  const unshare = useMutation({
    mutationFn: (userId: string) => unshareHost(hostId, userId),
    onSuccess: () => {
      setOpen(null);
      refresh();
    },
  });
  const error = shares.error ?? share.error ?? unshare.error;
  const busy = share.isPending || unshare.isPending;

  return (
    <div className="min-h-full flex flex-col">
      <div className="flex-1 pt-1">
        <PaneSection title="members" count={shares.data?.length}>
          {shares.data?.map((s) => (
            <PaneItem
              key={s.userId}
              title={s.name}
              side={levelLabel(s.level)}
              sub={`${s.email || 'password login'}, added ${formatAgo(s.createdAt)}`}
              open={open === s.userId}
              onToggle={() => setOpen(open === s.userId ? null : s.userId)}
            >
              <div className="flex flex-row flex-wrap items-center gap-2">
                <select
                  className={inputClass}
                  value={s.level}
                  disabled={busy}
                  onChange={(e) =>
                    share.mutate({ email: s.email, level: e.target.value })
                  }
                  aria-label={`access for ${s.name}`}
                >
                  {LEVELS.map((l) => (
                    <option key={l.value} value={l.value}>
                      {l.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className={dangerButtonClass}
                  disabled={busy}
                  onClick={() => {
                    if (confirm(`Stop sharing this machine with ${s.name}?`)) {
                      unshare.mutate(s.userId);
                    }
                  }}
                >
                  remove
                </button>
              </div>
            </PaneItem>
          ))}
          {shares.data?.length === 0 && (
            <p className="px-(--pane-x) py-1.5 text-sm text-muted border-b border-muted/30">
              Only you.
            </p>
          )}
          {error && (
            <p className="px-(--pane-x) py-1.5 text-sm text-red">
              {error.message}
            </p>
          )}
        </PaneSection>
        <PaneSection title="activity">
          <ul className="py-1 text-xs">
            {audit.data?.slice(0, ACTIVITY_SHOWN).map((a) => (
              <li
                key={a.id}
                className="px-(--pane-x) py-0.5 flex flex-row gap-2 min-w-0"
              >
                <span className="text-muted shrink-0 w-16">
                  {formatAgo(a.ts)}
                </span>
                <span className="shrink-0">{a.userName}</span>
                <span className="text-muted truncate">{a.action}</span>
              </li>
            ))}
            {audit.data?.length === 0 && (
              <li className="px-(--pane-x) py-0.5 text-muted">Nothing yet.</li>
            )}
          </ul>
        </PaneSection>
      </div>
      {/* As "+ new session" at the bottom of the navigator. */}
      <div className="sticky bottom-0 bg-bg p-(--pane-x) border-t border-muted">
        <Popover
          above
          label="+ invite"
          buttonClassName="w-full h-7 border border-muted/60 text-sm text-muted cursor-pointer hover:text-fg hover:border-fg"
        >
          {(close) => (
            <AddMember
              busy={share.isPending}
              onAdd={(email, level) =>
                share.mutate({ email, level }, { onSuccess: close })
              }
              onCancel={close}
            />
          )}
        </Popover>
      </div>
    </div>
  );
}

function AddMember({
  busy,
  onAdd,
  onCancel,
}: {
  busy: boolean;
  onAdd: (email: string, level: string) => void;
  onCancel: () => void;
}) {
  const [email, setEmail] = useState('');
  const [level, setLevel] = useState('read');
  return (
    <form
      className="space-y-2 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        if (email.trim()) {
          onAdd(email.trim(), level);
        }
      }}
    >
      <input
        className={`${inputClass} w-full`}
        placeholder="email, or username for password logins"
        value={email}
        // biome-ignore lint/a11y/noAutofocus: opened by an explicit click on invite
        autoFocus
        onChange={(e) => setEmail(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && onCancel()}
        aria-label="member email or username"
      />
      <div className="flex flex-row flex-wrap items-center gap-1">
        <select
          className={inputClass}
          value={level}
          onChange={(e) => setLevel(e.target.value)}
          aria-label="access"
        >
          {LEVELS.map((l) => (
            <option key={l.value} value={l.value}>
              {l.label}
            </option>
          ))}
        </select>
        <button
          type="submit"
          className={`${buttonClass} ml-auto`}
          disabled={busy || !email.trim()}
        >
          invite
        </button>
        <button type="button" className={buttonClass} onClick={onCancel}>
          cancel
        </button>
      </div>
    </form>
  );
}
