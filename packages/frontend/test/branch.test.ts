import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  activeBranch,
  allPrompts,
  gapBefore,
  promptsOf,
} from '../src/lib/branch.ts';
import type { EntryRow } from '../src/lib/dtos/session.ts';

const rows = (...specs: [string, string | null, number][]) =>
  new Map<string, EntryRow>(
    specs.map(([id, parentId, seq]) => [
      id,
      { seq, entry: { type: 'message', id, parentId, timestamp: '' } },
    ]),
  );
const ids = (branch: EntryRow[]) => branch.map((r) => r.entry.id);

test('follows the newest entry when it descends from the leaf', () => {
  const entries = rows(['a', null, 1], ['b', 'a', 2], ['c', 'b', 3]);
  assert.deepEqual(ids(activeBranch(entries, 'b')), ['a', 'b', 'c']);
});

test('uses the leaf after navigating back to another branch', () => {
  const entries = rows(
    ['a', null, 1],
    ['b', 'a', 2],
    ['c', 'b', 3],
    ['x', 'a', 4],
    ['y', 'b', 5],
  );
  assert.deepEqual(ids(activeBranch(entries, 'x')), ['a', 'x']);
});

test('without a known leaf, the newest chain', () => {
  const entries = rows(['a', null, 1], ['b', 'a', 2]);
  assert.deepEqual(ids(activeBranch(entries, null)), ['a', 'b']);
  assert.deepEqual(ids(activeBranch(entries, 'missing')), ['a', 'b']);
});

test('a missing parent at the top ends the chain', () => {
  const entries = rows(['b', 'a', 2], ['c', 'b', 3]);
  assert.deepEqual(ids(activeBranch(entries, 'c')), ['b', 'c']);
});

test('a gap in the middle is stepped over and reported', () => {
  // e3 and e4 aren't loaded: a jump to an earlier prompt loaded e1..e2, the tail e5..e6.
  const entries = rows(
    ['e1', null, 1],
    ['e2', 'e1', 2],
    ['e5', 'e4', 5],
    ['e6', 'e5', 6],
  );
  const branch = activeBranch(entries, 'e6');
  assert.deepEqual(ids(branch), ['e1', 'e2', 'e5', 'e6']);
  assert.deepEqual(
    branch.map((_, i) => gapBefore(branch, i)),
    [false, false, true, false],
  );
});

test('empty', () => {
  assert.deepEqual(activeBranch(new Map(), null), []);
});

test('prompts: text, numbering and the end of each run', () => {
  const at = (s: number) =>
    `2026-12-14T00:00:${String(s).padStart(2, '0')}.000Z`;
  const row = (
    id: string,
    seq: number,
    ts: string,
    role: string,
    content: unknown,
  ): EntryRow => ({
    seq,
    entry: {
      type: 'message',
      id,
      parentId: null,
      timestamp: ts,
      message: { role, content },
    },
  });
  const prompts = promptsOf([
    row('s', 1, at(0), 'system', ''),
    row('u1', 2, at(1), 'user', 'fix  the\nbug'),
    row('a1', 3, at(5), 'assistant', []),
    row('t1', 4, at(9), 'toolResult', []),
    row('u2', 5, at(20), 'user', [
      { type: 'image', data: '', mimeType: 'image/png' },
    ]),
  ]);
  assert.deepEqual(
    prompts.map((p) => [p.index, p.entryId, p.text, p.startedAt, p.endedAt]),
    [
      [1, 'u1', 'fix the bug', at(1), at(9)],
      [2, 'u2', '[image]', at(20), at(20)],
    ],
  );
});

test('all prompts: older ones from the index, then the loaded branch, numbered across both', () => {
  const user = (id: string, seq: number, text: string): EntryRow => ({
    seq,
    entry: {
      type: 'message',
      id,
      parentId: null,
      timestamp: `t${seq}`,
      message: { role: 'user', content: text },
    },
  });
  const loaded = [
    user('c', 30, 'third'),
    {
      seq: 31,
      entry: {
        type: 'message',
        id: 'r',
        parentId: 'c',
        timestamp: 't31',
        message: { role: 'assistant', content: [] },
      },
    } as EntryRow,
  ];
  const index = [
    user('b', 20, 'second'),
    user('a', 10, 'first'),
    user('c', 30, 'third'),
  ];
  assert.deepEqual(
    allPrompts(loaded, index, new Map(loaded.map((r) => [r.entry.id, r]))).map(
      (p) => [p.index, p.entryId, p.text, p.endedAt],
    ),
    [
      [1, 'a', 'first', null],
      [2, 'b', 'second', null],
      [3, 'c', 'third', 't31'],
    ],
  );
});

test('all prompts after a jump to an early prompt: the gap in the middle keeps its prompts', () => {
  const entry = (
    id: string,
    seq: number,
    parentId: string | null,
    role: string,
  ): EntryRow => ({
    seq,
    entry: {
      type: 'message',
      id,
      parentId,
      timestamp: `t${seq}`,
      message: { role, content: id },
    },
  });
  // Loaded: the first prompt with its reply (the jump), and the last prompt (the tail).
  // Prompts 2 and 3 are in between, known only from the index.
  const loaded = new Map(
    [
      entry('p1', 1, null, 'user'),
      entry('r1', 2, 'p1', 'assistant'),
      entry('p4', 9, 'r3', 'user'),
      entry('r4', 10, 'p4', 'assistant'),
    ].map((r) => [r.entry.id, r]),
  );
  const branch = activeBranch(loaded, null);
  const index = [
    entry('p1', 1, null, 'user'),
    entry('p2', 4, 'r1', 'user'),
    entry('p3', 7, 'x', 'user'),
    entry('p4', 9, 'r3', 'user'),
  ];
  assert.deepEqual(
    allPrompts(branch, index, loaded).map((p) => [
      p.index,
      p.entryId,
      p.endedAt,
    ]),
    [
      [1, 'p1', null],
      [2, 'p2', null],
      [3, 'p3', null],
      [4, 'p4', 't10'],
    ],
  );
});

test('a prompt ends at its last reply, not at a system stub written later', () => {
  const row = (
    id: string,
    seq: number,
    role: string,
    timestamp: string,
  ): EntryRow => ({
    seq,
    entry: {
      type: 'message',
      id,
      parentId: null,
      timestamp,
      message: { role, content: '' },
    },
  });
  const [prompt] = promptsOf([
    row('u', 1, 'user', 't1'),
    row('a', 2, 'assistant', 't2'),
    row('s', 3, 'system', 't9'),
  ]);
  assert.equal(prompt.endedAt, 't2');
});
