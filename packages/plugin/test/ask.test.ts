import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answerText, askTerminal, registerAskTool } from '../src/ask.ts';

const one = {
  header: 'Rows',
  question: 'Which rows?',
  options: [{ label: 'All' }, { label: 'Some', description: 'the filtered' }],
};
const many = { ...one, header: 'Columns', question: 'Columns?', multi: true };
const open = new AbortController().signal;

/** pi's dialogs, answered from a script: each select gets a row by its start, each input a text. */
function ui(script: (string | undefined)[]) {
  return {
    select: async (_title: string, rows: string[]) => {
      const next = script.shift();
      return next && rows.find((r) => r.startsWith(next));
    },
    input: async () => script.shift(),
  };
}

test('terminal: an option, several with own words, a skip', async () => {
  assert.deepEqual(
    await askTerminal(
      ui([
        'Some',
        // Ticked, unticked, then own words next to another.
        '[ ] All',
        '[x] All',
        '[ ] Some',
        'Type',
        ' and ids ',
        'Done',
        'Skip',
      ]),
      [one, many, one],
      open,
    ),
    [['Some'], ['Some', 'and ids'], []],
  );
});

test('terminal: Esc in the input goes back, Esc on the options closes', async () => {
  assert.equal(
    await askTerminal(ui(['Type', undefined, undefined]), [one], open),
    null,
  );
});

test('the model reads picks, own words and skips apart', () => {
  assert.equal(
    answerText([one, many, one], [['All'], ['Some', 'and ids'], []]),
    "Which rows?\n- All\n\nColumns?\n- Some\n- (in the user's own words) and ids\n\nWhich rows?\n- (skipped: decide yourself)",
  );
});

type Tool = {
  execute: (
    id: string,
    params: unknown,
    signal: AbortSignal | undefined,
    update: undefined,
    ctx: unknown,
  ) => Promise<{ details: unknown }>;
};
const toolWith = (web: Parameters<typeof registerAskTool>[1]) => {
  let tool: Tool | undefined;
  registerAskTool({ registerTool: (t: Tool) => (tool = t) } as never, web);
  return tool as Tool;
};

test('the first side to answer closes the other', async () => {
  let dialog: AbortSignal | undefined;
  const ctx = {
    mode: 'tui',
    abort: () => assert.fail('an answer must not stop the run'),
    ui: {
      // As pi's select: closes without a choice once its signal aborts.
      select: (_t: string, _r: string[], o: { signal: AbortSignal }) => {
        dialog = o.signal;
        return new Promise((r) =>
          o.signal.addEventListener('abort', () => r(undefined)),
        );
      },
    },
  };
  const result = await toolWith(() => async () => [['All']]).execute(
    'a',
    { questions: [one] },
    undefined,
    undefined,
    ctx,
  );
  assert.deepEqual(result.details, { answers: [['All']] });
  assert.equal(dialog?.aborted, true);

  let web: AbortSignal | undefined;
  const typed = await toolWith(() => (_ask, signal) => {
    web = signal;
    return new Promise(() => {});
  }).execute('b', { questions: [one] }, undefined, undefined, {
    mode: 'tui',
    ui: ui(['Some']),
  });
  assert.deepEqual(typed.details, { answers: [['Some']] });
  assert.equal(web?.aborted, true);
});

test('stopping the run closes the question', async () => {
  const run = new AbortController();
  let web: AbortSignal | undefined;
  const waiting = toolWith(() => (_ask, signal) => {
    web = signal;
    return new Promise(() => {});
  }).execute('a', { questions: [one] }, run.signal, undefined, { mode: 'rpc' });
  run.abort();
  await assert.rejects(waiting, /stopped/);
  assert.equal(web?.aborted, true);
});
