import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nearest, parseAnsi } from '../src/lib/ansi.ts';

test('ANSI colors become theme colors; other escapes go', () => {
  assert.deepEqual(parseAnsi('plain'), [{ text: 'plain' }]);
  assert.deepEqual(parseAnsi('pimux \x1b[32m●\x1b[39m'), [
    { text: 'pimux ' },
    { text: '●', color: 'green' },
  ]);
  assert.deepEqual(parseAnsi('\x1b[38;2;240;200;60m⚡ FULL\x1b[0m!'), [
    { text: '⚡ FULL', color: 'yellow' },
    { text: '!' },
  ]);
  assert.deepEqual(parseAnsi('\x1b[2mdim\x1b[22m back'), [
    { text: 'dim', color: 'muted' },
    { text: ' back' },
  ]);
  assert.deepEqual(
    parseAnsi(
      '\x1b[38;5;196mred\x1b[1m\x1b[0m\x1b]8;;https://x\x07link\x1b]8;;\x07',
    ),
    [{ text: 'red', color: 'red' }, { text: 'link' }],
  );
  assert.equal(nearest(128, 128, 128), 'muted');
  assert.equal(nearest(250, 250, 250), undefined);
  assert.equal(nearest(60, 120, 230), 'blue');
});
