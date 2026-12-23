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
  assert.match(
    (slashAction('/reload') as { refuse: string }).refuse,
    /only in its terminal/,
  );
  assert.match(
    (slashAction('/new now') as { refuse: string }).refuse,
    /only in its terminal/,
  );
  assert.equal(slashAction('/review the parser'), undefined);
  assert.equal(slashAction('/skill:pimux-widgets'), undefined);
  assert.equal(slashAction('hello'), undefined);
});

test('kept lists narrow in the browser: commands by match, files while the machine answers', async () => {
  const { filterCommands, narrowFiles } = await import(
    '../src/lib/completion.ts'
  );
  const commands = [
    { name: 'skill:pimux-widgets' },
    { name: 'review' },
    { name: 'pimux' },
  ];
  assert.deepEqual(
    filterCommands(commands, 'pim').map((c) => c.name),
    ['pimux', 'skill:pimux-widgets'],
  );
  assert.deepEqual(filterCommands(commands, 'zz'), []);
  assert.equal(filterCommands(commands, '').length, 3);
  const files = [
    { path: 'src/widgets/card.ts' },
    { path: 'src/index.ts' },
    { path: 'README.md' },
  ];
  assert.deepEqual(
    narrowFiles(files, 'card').map((f) => f.path),
    ['src/widgets/card.ts'],
  );
  assert.deepEqual(
    narrowFiles(files, 'src/i').map((f) => f.path),
    ['src/index.ts'],
  );
});
