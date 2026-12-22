import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HostSummary, SessionSummary } from '../src/lib/dtos/index.ts';
import { buildRows } from '../src/lib/sessionRows.ts';

const session = (
  id: string,
  hostId: string,
  extra: Partial<SessionSummary> = {},
) =>
  ({
    id,
    hostId,
    hostName: hostId,
    cwd: '/w',
    connected: false,
    live: null,
    uiRequest: null,
    parentSessionId: null,
    prompts: 1,
    activeMs: 0,
    createdAt: '2026-12-22T00:00:00Z',
    updatedAt: '2026-12-22T00:00:00Z',
    ...extra,
  }) as SessionSummary;

test('sessions an agent started nest under it, across machines; others stay roots', () => {
  const hosts = [
    { id: 'a', name: 'a' },
    { id: 'b', name: 'b' },
  ] as HostSummary[];
  const roots = buildRows(
    hosts,
    [
      session('caller', 'a'),
      session('remote', 'b', { invokedBy: 'caller' }),
      session('child', 'a', { parentSessionId: 'caller' }),
      session('orphan', 'b', { invokedBy: 'gone' }),
    ],
    new Map(),
  );
  assert.deepEqual(
    roots.map((r) => [r.id, r.subRows.map((c) => c.id)]),
    [
      ['caller', ['remote', 'child']],
      ['orphan', []],
    ],
  );
  assert.equal(roots[0].subRows[0].hostName, 'b');
});
