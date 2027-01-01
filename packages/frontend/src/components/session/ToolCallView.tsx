import { cn } from '@pi-aggregator/design';
import { use } from 'react';
import type { ContentBlock, PiMessage, ToolProgress } from '#/lib/dtos';
import { WidgetCard } from '../widgets/WidgetCard';
import { AskRecord } from './AskRecord';
import { FileFetch } from './FileFetch';
import { blocksOf, ImageBlock } from './ImageBlock';
import { AccessContext, useSessionBase } from './SessionBaseContext';

export type ToolCall = Extract<ContentBlock, { type: 'toolCall' }>;

export function toolSummary(args: Record<string, unknown>) {
  const pick = (key: string) =>
    typeof args?.[key] === 'string' ? (args[key] as string) : undefined;
  const summary =
    pick('command') ??
    pick('path') ??
    pick('file_path') ??
    pick('pattern') ??
    pick('query') ??
    pick('url') ??
    pick('task') ??
    pick('agent');
  if (summary) {
    return summary.split('\n')[0];
  }
  const json = JSON.stringify(args ?? {});
  return json === '{}' ? '' : json;
}

function filePath(args: Record<string, unknown>) {
  const path = args?.path ?? args?.file_path;
  return typeof path === 'string' ? path : undefined;
}

export function ToolCallView({
  call,
  result,
  running,
  progress,
}: {
  call: ToolCall;
  result?: PiMessage;
  running: boolean;
  progress?: ToolProgress;
}) {
  if (call.name === 'ask_user') {
    return <AskRecord call={call} result={result} />;
  }
  const status = result
    ? result.isError
      ? 'error'
      : 'done'
    : running
      ? 'running'
      : 'pending';
  const output = blocksOf(result?.content);
  const images = output.filter((b) => b.type === 'image');
  const liveText = (progress?.partialResult as { text?: string } | undefined)
    ?.text;

  return (
    <div className="my-1 border-l-2 border-muted pl-2 text-sm">
      <details className="group">
        <summary className="cursor-pointer select-none list-none flex flex-row gap-2 min-w-0">
          <span
            className={cn(
              'shrink-0',
              status === 'error' && 'text-red',
              status === 'running' && 'text-yellow animate-pulse',
              status === 'done' && 'text-green',
              status === 'pending' && 'text-muted',
            )}
          >
            {status === 'error' ? '✗' : status === 'done' ? '✓' : '•'}
          </span>
          <span className="font-bold shrink-0">{call.name}</span>
          <span className="text-muted truncate">
            {toolSummary(call.arguments)}
          </span>
        </summary>
        <div className="mt-1 space-y-1">
          {filePath(call.arguments) && (
            <FileFetch path={filePath(call.arguments) as string} />
          )}
          <pre className="p-2 bg-fg/5 overflow-x-auto whitespace-pre-wrap break-all">
            {JSON.stringify(call.arguments, null, 2)}
          </pre>
          {output.map((block, i) =>
            block.type === 'text' ? (
              <pre
                key={`text-${i}`}
                className={cn(
                  'p-2 bg-fg/5 overflow-x-auto whitespace-pre-wrap break-all max-h-96 overflow-y-auto',
                  result?.isError && 'text-red',
                )}
              >
                {block.text}
              </pre>
            ) : null,
          )}
          {!result && liveText && (
            <pre className="p-2 bg-fg/5 overflow-x-auto whitespace-pre-wrap break-all max-h-64 overflow-y-auto text-muted">
              {liveText}
            </pre>
          )}
        </div>
      </details>
      {call.name === 'widget_show' && result && !result.isError && (
        <ShownWidget details={result.details} />
      )}
      {/* Screenshots and images the agent looked at stay visible while the call is collapsed. */}
      {images.map((block, i) => (
        <ImageBlock
          key={`img-${i}`}
          alt={`${call.name} output`}
          block={block as Extract<typeof block, { type: 'image' }>}
        />
      ))}
    </div>
  );
}

/** What widget_show showed, inline under the call (its newest version: later edits show here too). */
function ShownWidget({ details }: { details: unknown }) {
  const base = useSessionBase();
  const access = use(AccessContext);
  const widgetId = (details as { widgetId?: unknown } | undefined)?.widgetId;
  const hostId = /^\/api\/hosts\/([^/]+)\//.exec(base)?.[1];
  if (typeof widgetId !== 'string' || !hostId) {
    return null;
  }
  return (
    <div className="mt-1">
      <WidgetCard
        hostId={hostId}
        widgetId={widgetId}
        sessionBase={base}
        canDrive={access !== 'read'}
      />
    </div>
  );
}
