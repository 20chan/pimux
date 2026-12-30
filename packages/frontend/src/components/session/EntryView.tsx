import { cn } from '@pi-aggregator/design';
import type { Prompt } from '#/lib/branch';
import type { PiEntry, PiMessage, ToolProgress } from '#/lib/dtos';
import { messageText } from '#/lib/history';
import { formatDuration, formatTime } from '#/lib/utils';
import { ContentBlocks } from './ContentBlocks';
import { FoldedPrompt } from './FoldedPrompt';
import { CopyPromptButton, ForkButton } from './ForkButton';
import { Markdown } from './Markdown';
import { TaggedPromptView, taggedOf } from './TaggedPromptView';

function Meta({ children }: { children: React.ReactNode }) {
  return <div className="text-muted text-sm my-1">{children}</div>;
}

function Summary({ title, text }: { title: string; text?: string }) {
  return (
    <details className="text-muted text-sm my-1">
      <summary className="cursor-pointer select-none">{title}</summary>
      {text && (
        <div className="pl-2 border-l border-muted">
          <Markdown text={text} />
        </div>
      )}
    </details>
  );
}

interface SubagentRun {
  agent?: string;
  status?: string;
  durationMs?: number;
}

/**
 * A pi-subagents result handed to the session (hidden in pi: the model reads it, and what follows is its answer to
 * it): which subagent, how it ended and when; its text unfolds from there.
 */
function SubagentResult({ entry }: { entry: PiEntry }) {
  const details = entry.details as
    | { runs?: SubagentRun[]; childKey?: string; outcome?: string }
    | undefined;
  const runs = details?.runs ?? [];
  const what = runs.length
    ? runs
        .map((r) =>
          [
            r.agent ?? 'subagent',
            r.status,
            r.durationMs ? formatDuration(r.durationMs) : '',
          ]
            .filter(Boolean)
            .join(' '),
        )
        .join(', ')
    : [details?.childKey, details?.outcome].filter(Boolean).join(' ');
  const text =
    typeof entry.content === 'string'
      ? entry.content
      : (entry.content ?? [])
          .map((b) => ('text' in b ? b.text : ''))
          .join('\n');
  // Heads the reply to it inside one cyan line (Transcript); like a tool's line, a click shows the text.
  return (
    <details className="mb-1 text-sm">
      <summary className="cursor-pointer select-none list-none flex flex-row gap-2 min-w-0">
        <span className="font-bold shrink-0 text-cyan">from subagent</span>
        <span className="text-muted truncate">
          {what} {formatTime(entry.timestamp)}
        </span>
      </summary>
      <pre className="mt-1 p-2 bg-fg/5 overflow-x-auto whitespace-pre-wrap break-all max-h-96 overflow-y-auto">
        {text}
      </pre>
    </details>
  );
}

/** A pi-subagents result handed to the session. */
export const isSubagentResult = (entry: PiEntry) =>
  entry.type === 'custom_message' &&
  Boolean(entry.customType?.startsWith('subagent-'));

export function MessageView({
  message,
  results,
  tools,
  entryId,
  prompt,
}: {
  message: PiMessage;
  /** Set for persisted messages; enables "edit" on user prompts. */
  entryId?: string;
  /** The prompt this user message starts: its number, time and run length go above it. */
  prompt?: Prompt;
  results: Map<string, PiMessage>;
  tools: Map<string, ToolProgress>;
}) {
  switch (message.role) {
    case 'user': {
      const tagged = taggedOf(message.content);
      return (
        <div className="mt-4 mb-2">
          {prompt && (
            <div className="text-xs text-muted mb-0.5">
              <span className="text-fg font-bold">#{prompt.index}</span>
              <span className="ml-2">{formatTime(prompt.startedAt)}</span>
              {prompt.endedAt && (
                <span className="ml-2">
                  {formatDuration(
                    new Date(prompt.endedAt).getTime() -
                      new Date(prompt.startedAt).getTime(),
                  )}
                </span>
              )}
            </div>
          )}
          <div className="p-2 bg-fg/10 border-l-2 border-muted">
            <span className="float-right ml-2 text-sm flex flex-row items-center gap-2">
              <CopyPromptButton text={messageText(message.content)} />
              {entryId && <ForkButton entryId={entryId} />}
            </span>
            <FoldedPrompt>
              {tagged ? (
                <TaggedPromptView tagged={tagged} />
              ) : (
                <ContentBlocks content={message.content} />
              )}
            </FoldedPrompt>
          </div>
        </div>
      );
    }
    case 'assistant':
      return (
        <div className="my-2">
          <ContentBlocks
            content={message.content}
            results={results}
            tools={tools}
          />
          {message.stopReason === 'error' && (
            <div className="text-red text-sm">
              error: {message.errorMessage ?? 'unknown'}
            </div>
          )}
          {message.stopReason === 'aborted' && <Meta>aborted</Meta>}
        </div>
      );
    case 'bashExecution':
      return (
        <details className="my-1 border-l-2 border-muted pl-2 text-sm">
          <summary className="cursor-pointer select-none">
            <span className="font-bold">$</span> {message.command}
            {message.exitCode ? (
              <span className="text-red"> (exit {message.exitCode})</span>
            ) : null}
          </summary>
          <pre className="p-2 bg-fg/5 overflow-x-auto whitespace-pre-wrap break-all max-h-96 overflow-y-auto">
            {message.output}
          </pre>
        </details>
      );
    case 'custom':
      return message.display ? (
        <div className="my-1 text-sm border-l-2 border-cyan pl-2">
          <div className="text-muted">{message.customType}</div>
          <ContentBlocks content={message.content} />
        </div>
      ) : null;
    // Shown inside their tool call; system prompts are never interesting on a phone.
    case 'toolResult':
    case 'system':
      return null;
    default:
      return null;
  }
}

export function EntryView({
  entry,
  results,
  tools,
  prompt,
}: {
  entry: PiEntry;
  prompt?: Prompt;
  results: Map<string, PiMessage>;
  tools: Map<string, ToolProgress>;
}) {
  switch (entry.type) {
    case 'message':
      return entry.message ? (
        <MessageView
          message={entry.message}
          entryId={entry.id}
          prompt={prompt}
          results={results}
          tools={tools}
        />
      ) : null;
    case 'custom_message':
      if (entry.customType?.startsWith('subagent-')) {
        return <SubagentResult entry={entry} />;
      }
      return entry.display ? (
        <div className={cn('my-1 text-sm border-l-2 border-cyan pl-2')}>
          <div className="text-muted">{entry.customType}</div>
          <ContentBlocks content={entry.content} />
        </div>
      ) : null;
    case 'compaction':
      return (
        <Summary
          title={`compacted${entry.tokensBefore ? ` (${Math.round(entry.tokensBefore / 1000)}k tokens)` : ''}`}
          text={entry.summary}
        />
      );
    case 'branch_summary':
      return <Summary title="branch summary" text={entry.summary} />;
    case 'model_change':
      return (
        <Meta>
          model {entry.provider}/{entry.modelId}
        </Meta>
      );
    case 'thinking_level_change':
      return <Meta>thinking {entry.thinkingLevel}</Meta>;
    default:
      return null;
  }
}
