import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answerOf, EMPTY_DRAFT, nextOpen } from '../src/lib/ask.ts';

const question = {
  header: 'Columns',
  question: 'Which columns?',
  options: [{ label: 'Email' }, { label: 'Code' }, { label: 'Status' }],
  multi: true,
};

test('an answer is the picks in order, then the typed text; a skip is empty', () => {
  const draft = { picks: [2, 0], text: ' and the id ', done: true };
  assert.deepEqual(answerOf(question, draft), [
    'Email',
    'Status',
    'and the id',
  ]);
  assert.deepEqual(answerOf(question, { ...EMPTY_DRAFT, text: ' \n' }), []);
});

test('goes to the next open question, back to one passed over, then none', () => {
  const open = EMPTY_DRAFT;
  const done = { ...EMPTY_DRAFT, done: true };
  assert.equal(nextOpen([done, open, open], 0), 1);
  assert.equal(nextOpen([open, done, done], 2), 0);
  assert.equal(nextOpen([done, done], 1), null);
});
