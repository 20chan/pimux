import type {
  ExtensionAPI,
  ExtensionContext,
} from '@earendil-works/pi-coding-agent';
import type { Ask, AskQuestion } from '@pi-aggregator/protocol';
import { Type } from 'typebox';

/** Shows a question on the web; resolves with its answers, or never once `signal` has closed it. */
export type AskWeb = (ask: Ask, signal: AbortSignal) => Promise<string[][]>;

const OWN = 'Type your own answer…';
const SKIP = 'Skip (let the agent decide)';
const DONE = 'Done';

/** The answers as the model reads them: options as picked, anything else in the user's own words. */
export function answerText(questions: AskQuestion[], answers: string[][]) {
  return questions
    .map((q, i) => {
      const labels = new Set(q.options.map((o) => o.label));
      const lines = answers[i].map((a) =>
        labels.has(a) ? `- ${a}` : `- (in the user's own words) ${a}`,
      );
      return [
        q.question,
        ...(lines.length > 0 ? lines : ['- (skipped: decide yourself)']),
      ].join('\n');
    })
    .join('\n\n');
}

/** The questions as pi's own dialogs, one after another; null: closed with Esc, or by `signal`. */
export async function askTerminal(
  ui: Pick<ExtensionContext['ui'], 'select' | 'input'>,
  questions: AskQuestion[],
  signal: AbortSignal,
): Promise<string[][] | null> {
  const answers: string[][] = [];
  for (const q of questions) {
    const picked = new Set<string>();
    let own = '';
    for (;;) {
      const rows = q.options.map((o) => {
        const mark = q.multi ? (picked.has(o.label) ? '[x] ' : '[ ] ') : '';
        return `${mark}${o.label}${o.description ? ` (${o.description})` : ''}`;
      });
      const ownRow = own ? `[x] ${own}` : OWN;
      const choice = await ui.select(
        q.question,
        [...rows, ownRow, ...(q.multi ? [DONE] : []), SKIP],
        { signal },
      );
      if (choice === undefined || signal.aborted) {
        return null;
      }
      if (choice === SKIP) {
        picked.clear();
        own = '';
        break;
      }
      if (choice === DONE) {
        break;
      }
      if (choice === ownRow) {
        // Esc in the input goes back to the options.
        const typed = await ui.input(q.question, undefined, { signal });
        if (signal.aborted) {
          return null;
        }
        own = typed?.trim() ?? own;
        if (own && !q.multi) {
          break;
        }
        continue;
      }
      const { label } = q.options[rows.indexOf(choice)];
      if (!q.multi) {
        picked.add(label);
        break;
      }
      if (!picked.delete(label)) {
        picked.add(label);
      }
    }
    answers.push([
      ...q.options.map((o) => o.label).filter((l) => picked.has(l)),
      ...(own ? [own] : []),
    ]);
  }
  return answers;
}

/** `ask_user`: questions with options, answered on the web or in this terminal, whichever comes first. */
export function registerAskTool(pi: ExtensionAPI, web: () => AskWeb | null) {
  pi.registerTool({
    name: 'ask_user',
    label: 'Ask the user',
    description:
      'Asks the user one to four questions with options to pick from, and waits for the answers (they may take hours). They can always type their own answer or skip a question, so give no "other" option. Put related questions in one call.',
    promptSnippet:
      'Ask the user questions with options to pick from, and wait for the answers',
    promptGuidelines: [
      'When what to do next depends on a choice only the user can make, ask with ask_user instead of listing options in your reply. Decide small or obvious things yourself. Put the option you recommend first, with "(recommended)" after its label.',
    ],
    // One panel at a time.
    executionMode: 'sequential',
    parameters: Type.Object({
      questions: Type.Array(
        Type.Object({
          header: Type.String({
            maxLength: 24,
            description: 'One or two words, for its tab',
          }),
          question: Type.String({ description: 'The full question' }),
          options: Type.Array(
            Type.Object({
              label: Type.String({ description: 'A few words' }),
              description: Type.Optional(
                Type.String({
                  description: 'What picking it means, in a sentence',
                }),
              ),
            }),
            { minItems: 2, maxItems: 8 },
          ),
          multi: Type.Optional(
            Type.Boolean({ description: 'Several options may be picked' }),
          ),
        }),
        { minItems: 1, maxItems: 4 },
      ),
    }),
    async execute(id, { questions }, signal, _update, ctx) {
      const onWeb = web();
      const terminal = ctx.mode === 'tui';
      if (!onWeb && !terminal) {
        throw new Error('nobody can answer here: decide yourself');
      }
      // Closes the question everywhere: answered on one side, or the run stopped.
      const closed = new AbortController();
      const stop = () => closed.abort();
      signal?.addEventListener('abort', stop);
      try {
        const answers = await new Promise<string[][]>((resolve, reject) => {
          const stopped = () => reject(new Error('stopped before an answer'));
          if (signal?.aborted) {
            stopped();
            return;
          }
          closed.signal.addEventListener('abort', stopped);
          onWeb?.(
            { id, at: new Date().toISOString(), questions },
            closed.signal,
          ).then(resolve, reject);
          if (terminal) {
            askTerminal(ctx.ui, questions, closed.signal).then((a) => {
              if (a) {
                resolve(a);
              } else if (!closed.signal.aborted) {
                // Esc, as anywhere else while pi works, stops the run.
                ctx.abort();
                stopped();
              }
            }, reject);
          }
        });
        return {
          content: [{ type: 'text', text: answerText(questions, answers) }],
          details: { answers },
        };
      } finally {
        signal?.removeEventListener('abort', stop);
        closed.abort();
      }
    },
  });
}
