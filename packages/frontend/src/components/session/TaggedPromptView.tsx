import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Bot, LayoutPanelTop } from 'lucide-react';
import type { ContentBlock } from '#/lib/dtos';
import { type TaggedPrompt, taggedPrompt } from '#/lib/taggedPrompt';
import { sessionsQueryOptions } from '../queries';
import { Markdown } from './Markdown';

/** A user message that is only one tagged prompt (another agent's message, a widget's send), if it is one. */
export function taggedOf(
  content: string | ContentBlock[] | undefined,
): TaggedPrompt | undefined {
  if (typeof content === 'string') {
    return taggedPrompt(content);
  }
  const blocks = content ?? [];
  return blocks.length === 1 && blocks[0].type === 'text'
    ? taggedPrompt(blocks[0].text)
    : undefined;
}

function pretty(json: string) {
  try {
    return JSON.stringify(JSON.parse(json), null, 2);
  } catch {
    return json;
  }
}

/** Who a tagged prompt is from, above what it says. */
export function TaggedPromptView({ tagged }: { tagged: TaggedPrompt }) {
  const sessions = useQuery(sessionsQueryOptions).data;
  if (tagged.kind === 'widget') {
    return (
      <div>
        <div className="flex flex-row items-center gap-1.5 text-xs text-muted mb-1">
          <LayoutPanelTop size={13} />
          <span>
            sent from widget <b className="text-fg">{tagged.widget}</b> · v
            {tagged.version}
          </span>
        </div>
        <pre className="text-xs whitespace-pre-wrap break-words m-0">
          {pretty(tagged.json)}
        </pre>
      </div>
    );
  }
  const from = sessions?.find((s) => s.id === tagged.fromSession);
  const title = tagged.fromTitle ?? 'a session';
  return (
    <div>
      <div className="flex flex-row flex-wrap items-center gap-x-1.5 text-xs text-muted mb-1">
        <Bot size={13} />
        <span>
          {tagged.reply ? 'reply from the agent of' : 'from the agent of'}{' '}
          {from ? (
            <Link
              to="/s/$hostId/$sessionId"
              params={{ hostId: from.hostId, sessionId: from.id }}
              className="text-fg underline decoration-muted"
            >
              {title}
            </Link>
          ) : (
            <span className="text-fg">{title}</span>
          )}{' '}
          on {tagged.fromHost}
        </span>
      </div>
      <Markdown text={tagged.body} />
    </div>
  );
}
