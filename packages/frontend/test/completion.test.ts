import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyCompletion,
  completionAt,
  slashAction,
  webCommand,
} from '../src/lib/completion.ts';

test('the completion at the caret: @ anywhere after a space, / only at the start', () => {
  assert.deepEqual(completionAt('look at @src/wi', 15), {
    kind: 'file',
    query: 'src/wi',
    start: 8,
    end: 15,
  });
  assert.deepEqual(completionAt('@', 1), {
    kind: 'file',
    query: '',
    start: 0,
    end: 1,
  });
  assert.equal(completionAt('mail me@example.com', 19), undefined);
  assert.deepEqual(completionAt('/comp', 5), {
    kind: 'command',
    query: 'comp',
    start: 0,
    end: 5,
  });
  assert.equal(completionAt('a /comp', 7), undefined);
  assert.equal(completionAt('/compact now', 12), undefined);
});

test('applying: a file is a plain path, a folder keeps searching, a command gets its slash', () => {
  const at = completionAt('read @wid please', 9) as NonNullable<
    ReturnType<typeof completionAt>
  >;
  assert.deepEqual(applyCompletion('read @wid please', at, 'src/widget.ts'), {
    text: 'read src/widget.ts  please',
    caret: 19,
  });
  assert.deepEqual(
    applyCompletion('read @wid', { ...at, end: 9 }, 'src/', true),
    { text: 'read @src/', caret: 10 },
  );
  const cmd = completionAt('/co', 3) as NonNullable<
    ReturnType<typeof completionAt>
  >;
  assert.deepEqual(applyCompletion('/co', cmd, 'compact'), {
    text: '/compact ',
    caret: 9,
  });
});

test('web commands: the built-ins pi runs only in its terminal', () => {
  assert.deepEqual(webCommand('/compact'), {
    command: 'compact',
    instructions: '',
  });
  assert.deepEqual(webCommand('/compact keep the API notes'), {
    command: 'compact',
    instructions: 'keep the API notes',
  });
  assert.deepEqual(webCommand('/model anthropic/claude-x'), {
    command: 'model',
    model: 'anthropic/claude-x',
  });
  assert.deepEqual(webCommand('/name release prep'), {
    command: 'name',
    name: 'release prep',
  });
  assert.equal(webCommand('/model'), undefined);
  assert.equal(webCommand('/review this'), undefined);
  assert.equal(webCommand('compact'), undefined);
});

test('arguments: /model and /thinking complete their first value', () => {
  assert.deepEqual(completionAt('/model anth', 11), {
    kind: 'argument',
    command: 'model',
    query: 'anth',
    start: 7,
    end: 11,
  });
  assert.deepEqual(completionAt('/thinking ', 10), {
    kind: 'argument',
    command: 'thinking',
    query: '',
    start: 10,
    end: 10,
  });
  assert.equal(completionAt('/model a b', 10), undefined);
  const arg = completionAt('/model an', 9) as NonNullable<
    ReturnType<typeof completionAt>
  >;
  // A space after the value closes the list, so Enter then sends.
  assert.deepEqual(applyCompletion('/model an', arg, 'anthropic/claude-x'), {
    text: '/model anthropic/claude-x ',
    caret: 26,
  });
  assert.equal(completionAt('/model anthropic/claude-x ', 26), undefined);
});

test('slash actions: web commands run here, pi built-ins never reach the model, the rest goes to pi', () => {
  assert.deepEqual(slashAction('/model x/y'), {
    command: 'model',
    model: 'x/y',
  });
  assert.deepEqual(slashAction('/model'), {
    refuse: '/model needs a value: pick one from the list',
    complete: 'model',
  });
  // Done by the web app, as pi's own /reload.
  assert.deepEqual(slashAction('/reload'), { command: 'reload' });
  assert.equal(webCommand('/reload now'), undefined);
  assert.match(
    (slashAction('/new now') as { refuse: string }).refuse,
    /only in its terminal/,
  );
  assert.equal(slashAction('/review the parser'), undefined);
  assert.equal(slashAction('/skill:pimux-widgets'), undefined);
  assert.equal(slashAction('hello'), undefined);
});

test('fzf: commands and held file results, with the positions it matched', async () => {
  const { filterCommands, matchFiles } = await import(
    '../src/lib/completion.ts'
  );
  const commands = [
    { name: 'skill:pimux-widgets' },
    { name: 'review' },
    { name: 'pimux' },
  ];
  const pim = filterCommands(commands, 'pim');
  assert.deepEqual(
    pim.map((c) => c.item.name),
    ['pimux', 'skill:pimux-widgets'],
  );
  assert.deepEqual([...pim[0].positions].sort(), [0, 1, 2]);
  assert.deepEqual(filterCommands(commands, 'zz'), []);
  assert.equal(filterCommands(commands, '').length, 3);
  const files = [
    { path: 'src/widgets/card.ts' },
    { path: 'src/index.ts' },
    { path: 'README.md' },
  ];
  assert.deepEqual(
    matchFiles(files, 'wcard', true).map((f) => f.item.path),
    ['src/widgets/card.ts'],
  );
  // fzf: index.ts first (the "i" after the folder); widgets/card.ts matches too, below it.
  const inSrc = matchFiles(files, 'src/i', true);
  assert.deepEqual(
    inSrc.map((f) => f.item.path),
    ['src/index.ts', 'src/widgets/card.ts'],
  );
  assert.deepEqual(
    [...inSrc[0].positions].sort((a, b) => a - b),
    [0, 1, 2, 3, 4],
  );
  // Fresh results keep the machine's order and all of them.
  assert.equal(matchFiles(files, 'zzz', false).length, 3);
});

test('argument values match with fzf too', async () => {
  const { matchValues } = await import('../src/lib/completion.ts');
  const models = [
    'anthropic/claude-opus-5-5',
    'openai/gpt-x',
    'claude-bridge/claude-opus-5-5',
  ];
  assert.deepEqual(
    matchValues(models, 'cbop', (m) => m).map((m) => m.item),
    ['claude-bridge/claude-opus-5-5'],
  );
  assert.deepEqual(
    matchValues(['off', 'low', 'high'], '', (l) => l).map((m) => m.item),
    ['off', 'low', 'high'],
  );
  assert.deepEqual(
    matchValues(['off', 'low', 'medium', 'high'], 'hi', (l) => l).map(
      (m) => m.item,
    ),
    ['high'],
  );
});

test('in a folder, fzf on what follows it, the folder itself stressed', async () => {
  const { matchFiles } = await import('../src/lib/completion.ts');
  const files = [
    { path: 'src/widgets/card.ts' },
    { path: 'src/index.ts' },
    { path: 'README.md' },
  ];
  const found = matchFiles(files, 'src/dx', true);
  assert.deepEqual(
    found.map((f) => f.item.path),
    ['src/index.ts'],
  );
  assert.ok([0, 1, 2, 3].every((i) => found[0].positions.has(i)));
});
