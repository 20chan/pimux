import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyCompletion,
  completionAt,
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
