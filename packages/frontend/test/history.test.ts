import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  arrowAction,
  browse,
  messageText,
  NOT_BROWSING,
  promptHistory,
} from '../src/lib/history.ts';

test('history: newest first, a repeat moves to the front, empty ones left out, at most 100', () => {
  assert.deepEqual(promptHistory(['a', ' b ', '', 'a', 'c']), ['c', 'a', 'b']);
  assert.equal(
    promptHistory(Array.from({ length: 150 }, (_, i) => `p${i}`)).length,
    100,
  );
  assert.equal(
    messageText([{ type: 'text', text: 'one\ntwo' }, { type: 'image' }]),
    'one\ntwo',
  );
});

test('arrows as in pi: Up browses only from the first line when empty, browsing or at the start', () => {
  const at = {
    empty: false,
    browsing: false,
    atStart: false,
    firstLine: true,
    lastLine: true,
  };
  assert.equal(arrowAction('ArrowUp', at), 'start');
  assert.equal(arrowAction('ArrowUp', { ...at, atStart: true }), 'previous');
  assert.equal(arrowAction('ArrowUp', { ...at, empty: true }), 'previous');
  assert.equal(arrowAction('ArrowUp', { ...at, browsing: true }), 'previous');
  assert.equal(
    arrowAction('ArrowUp', { ...at, firstLine: false, browsing: true }),
    null,
  );
  assert.equal(arrowAction('ArrowDown', at), 'end');
  assert.equal(arrowAction('ArrowDown', { ...at, browsing: true }), 'next');
  assert.equal(
    arrowAction('ArrowDown', { ...at, browsing: true, lastLine: false }),
    null,
  );
});

test('browsing keeps what was typed and gives it back past the newest prompt', () => {
  const history = ['newest\nline 2', 'older'];
  const typed = { text: 'half typed', caret: 4 };
  // Each step must exist for the next.
  const must = <T>(v: T | null): T => {
    assert.ok(v);
    return v;
  };
  const back = must(browse(history, NOT_BROWSING, -1, typed));
  assert.deepEqual(
    [back?.text, back?.caret, back?.state.index],
    ['newest\nline 2', 0, 0],
  );
  const older = must(
    browse(history, back.state, -1, { text: back.text, caret: 0 }),
  );
  assert.deepEqual([older?.text, older?.caret], ['older', 0]);
  assert.equal(
    browse(history, older.state, -1, { text: 'older', caret: 0 }),
    null,
  );
  const forward = must(
    browse(history, older.state, 1, { text: 'older', caret: 0 }),
  );
  // Going forward puts the caret at the end.
  assert.deepEqual(
    [forward?.text, forward?.caret],
    ['newest\nline 2', 'newest\nline 2'.length],
  );
  const draft = browse(history, forward.state, 1, {
    text: forward.text,
    caret: 0,
  });
  assert.deepEqual(
    [draft?.text, draft?.caret, draft?.state.index],
    ['half typed', 4, -1],
  );
  assert.equal(browse([], NOT_BROWSING, -1, typed), null);
});
