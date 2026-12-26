import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  rememberedStatuses,
  rememberStatuses,
  statusEntries,
} from '../src/lib/statusLine.ts';

const memory = () => {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  } as unknown as Storage;
};

test("status line: the session's last one, else its machine's; one known to show none stays none", () => {
  const storage = memory();
  assert.equal(rememberedStatuses(storage, 's1', 'h1'), null, 'nothing known');
  rememberStatuses(storage, 's1', 'h1', { pimux: 'pimux ●', b: ' ' });
  assert.deepEqual(rememberedStatuses(storage, 's1', 'h1'), {
    pimux: 'pimux ●',
  });
  // Another session on that machine, never seen: the machine's line.
  assert.deepEqual(rememberedStatuses(storage, 's2', 'h1'), {
    pimux: 'pimux ●',
  });
  // A session seen with none: none, even though its machine has one.
  rememberStatuses(storage, 's3', 'h1', {});
  assert.deepEqual(rememberedStatuses(storage, 's3', 'h1'), {});
  assert.deepEqual(
    rememberedStatuses(storage, 's2', 'h1'),
    { pimux: 'pimux ●' },
    "an empty one leaves the machine's",
  );
  assert.deepEqual(statusEntries({ b: 'B', a: 'A' }), [
    ['a', 'A'],
    ['b', 'B'],
  ]);
});
