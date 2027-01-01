import type { AskQuestion } from '@pi-aggregator/protocol';
import type { PiMessage } from '#/lib/dtos';
import type { ToolCall } from './ToolCallView';

/** An `ask_user` call in the transcript: each question with its answer. Until then a tool's line (AskPanel has it). */
export function AskRecord({
  call,
  result,
}: {
  call: ToolCall;
  result?: PiMessage;
}) {
  // Still being written by the model, it may be partial.
  const asked = call.arguments.questions;
  const questions = (Array.isArray(asked) ? asked : []) as AskQuestion[];
  if (!result) {
    return (
      <details className="my-1 border-l-2 border-yellow pl-2 text-sm">
        <summary className="cursor-pointer select-none list-none flex flex-row gap-2 min-w-0">
          <span className="font-bold shrink-0 text-yellow">asks</span>
          <span className="text-muted truncate">
            {questions
              .map((q) => q?.header)
              .filter(Boolean)
              .join(', ')}
          </span>
        </summary>
        {questions.map((q, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a call's questions keep their order
          <div key={i}>{q?.question}</div>
        ))}
      </details>
    );
  }
  const answers = (result.details as { answers?: string[][] } | undefined)
    ?.answers;
  return (
    <div className="my-1 border-l-2 border-muted pl-2 text-sm space-y-1 break-words">
      {questions.map((q, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a call's questions keep their order
        <div key={i}>
          <div className="text-muted whitespace-pre-wrap">{q.question}</div>
          {answers?.[i]?.map((a) => (
            <div key={a} className="flex flex-row gap-2">
              <span className="text-green">→</span>
              <span className="min-w-0 whitespace-pre-wrap">{a}</span>
            </div>
          ))}
          {!answers?.[i]?.length && (
            <div className="text-muted">
              → {answers ? 'skipped' : 'not answered'}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
