import { useMutation } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Check, Copy, Pencil } from 'lucide-react';
import { createContext, use, useState } from 'react';
import { forkSession, sessionPath, waitForSession } from '#/lib/api';
import { setDraft } from '#/lib/drafts';
import { copyText } from '#/lib/utils/clipboard';
import { useSessionBase } from './SessionBaseContext';

/** hostId when the session is headless and connected (pi RPC `fork` is available), else null. */
export const ForkContext = createContext<string | null>(null);

export function ForkButton({ entryId }: { entryId: string }) {
  const hostId = use(ForkContext);
  const base = useSessionBase();
  const navigate = useNavigate();
  const fork = useMutation({
    mutationFn: async () => {
      if (!hostId) {
        throw new Error('not forkable');
      }
      const { sessionId, text } = await forkSession(base, entryId);
      await waitForSession(hostId, sessionId);
      setDraft(sessionPath(hostId, sessionId), text ?? '');
      await navigate({
        to: '/s/$hostId/$sessionId',
        params: { hostId, sessionId },
      });
    },
  });

  if (!hostId) {
    return null;
  }
  return (
    <span>
      <button
        type="button"
        aria-label="edit and resend from here"
        title="edit and resend from here (forks a new session)"
        className="text-muted hover:text-fg cursor-pointer"
        disabled={fork.isPending}
        onClick={() => fork.mutate()}
      >
        <Pencil size={14} />
      </button>
      {fork.error && <span className="text-red"> {fork.error.message}</span>}
    </span>
  );
}

/** Copies a sent prompt's text as it was typed; a check shows for a moment. */
export function CopyPromptButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  if (!text) {
    return null;
  }
  return (
    <button
      type="button"
      aria-label="copy prompt"
      title={copied ? 'copied' : 'copy prompt'}
      className={
        copied
          ? 'text-green cursor-pointer'
          : 'text-muted hover:text-fg cursor-pointer'
      }
      onClick={() =>
        void copyText(text).then((ok) => {
          setCopied(ok);
          setTimeout(() => setCopied(false), 1200);
        })
      }
    >
      {copied ? <Check size={14} /> : <Copy size={14} />}
    </button>
  );
}
