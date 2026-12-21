import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { findPi, readSession, scanSession } from '../src/sessions.ts';

const line = (o: unknown) => `${JSON.stringify(o)}\n`;
const message = (id: string, role: string, content: unknown) =>
  line({
    type: 'message',
    id,
    parentId: null,
    timestamp: `2026-12-14T00:0${id.length}:00.000Z`,
    message: { role, content },
  });

async function sessionFile(body: string) {
  const file = join(await mkdtemp(join(tmpdir(), 'agg-scan-')), 's.jsonl');
  await writeFile(file, body);
  return file;
}

test('scan counts prompts, takes the first as title, ignores "user" inside other text', async () => {
  const file = await sessionFile(
    line({
      type: 'session',
      id: 's1',
      cwd: '/w',
      timestamp: '2026-12-14T00:00:00.000Z',
    }) +
      message('a', 'system', 'the user said') +
      message('bb', 'user', [
        { type: 'image', data: '', mimeType: 'image/png' },
      ]) +
      message('ccc', 'user', 'fix the bug') +
      message('dddd', 'assistant', [
        { type: 'text', text: 'the "user" asked' },
      ]) +
      message('eeeee', 'toolResult', [
        { type: 'text', text: '{"role":"user"}' },
      ]) +
      message('ffffff', 'user', 'thanks'),
  );
  assert.deepEqual(await scanSession(file), {
    id: 's1',
    cwd: '/w',
    createdAt: '2026-12-14T00:00:00.000Z',
    prompts: 3,
    title: 'fix the bug',
    lastEntryId: 'ffffff',
    // ccc (00:03) → its tool result eeeee (00:05); the other prompts got no reply.
    activeMs: 120_000,
  });
});

test('scan rejects files that are not pi sessions', async () => {
  assert.equal(
    await scanSession(await sessionFile(message('a', 'user', 'x'))),
    null,
  );
});

test('read: metadata, sanitized entries, leaf = last entry', async () => {
  const file = await sessionFile(
    line({
      type: 'session',
      id: 's2',
      cwd: '/w',
      timestamp: '2026-12-14T00:00:00.000Z',
    }) +
      line({
        type: 'model_change',
        id: 'm',
        parentId: null,
        timestamp: '',
        provider: 'p',
        modelId: 'x',
      }) +
      message('u', 'user', 'hello') +
      'not json\n',
  );
  const { session, entries } = await readSession(file);
  assert.deepEqual(session, {
    id: 's2',
    cwd: '/w',
    createdAt: '2026-12-14T00:00:00.000Z',
    model: 'p/x',
    title: 'hello',
    leafId: 'u',
  });
  assert.deepEqual(
    entries.map((e) => e.id),
    ['m', 'u'],
  );
});

test('read: pages by size, every entry once, in order', async () => {
  const big = 'x'.repeat(400);
  const file = await sessionFile(
    line({ type: 'session', id: 's3', cwd: '/w' }) +
      ['a', 'b', 'c', 'd', 'e']
        .map((id) => message(id, 'user', `${id}${big}`))
        .join(''),
  );
  // An entry larger than the budget still goes, alone on its page.
  const one = await readSession(file, 0, 10);
  assert.deepEqual([one.entries.length, one.next], [1, 1]);

  // Room for two entries per page.
  const budget = Buffer.byteLength(JSON.stringify(one.entries[0])) * 2.5;
  const ids: string[] = [];
  let start: number | null = 0;
  let pages = 0;
  while (start !== null) {
    const page = await readSession(file, start, budget);
    assert.equal(page.session.leafId, 'e', 'metadata covers the whole file');
    ids.push(...page.entries.map((e) => e.id));
    start = page.next;
    pages++;
  }
  assert.deepEqual(ids, ['a', 'b', 'c', 'd', 'e']);
  assert.equal(pages, 3);
});

test('scan: active time sums each prompt to its last reply, not idle time or late entries', async () => {
  const at = (minute: number, role: string, id: string) =>
    line({
      type: 'message',
      id,
      parentId: null,
      timestamp: new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString(),
      message: { role, content: [{ type: 'text', text: id }] },
    });
  const file = await sessionFile(
    line({ type: 'session', id: 's4', cwd: '/w' }) +
      at(0, 'user', 'p1') +
      at(2, 'assistant', 'r1') +
      at(3, 'toolResult', 't1') +
      // An hour idle, then a second prompt.
      at(63, 'user', 'p2') +
      at(65, 'assistant', 'r2') +
      // Written weeks later on resume: not work.
      at(40000, 'system', 'stub'),
  );
  assert.equal((await scanSession(file))?.activeMs, 5 * 60_000);
});

test('findPi skips node_modules/.bin (pnpm puts the dev dependency first)', () => {
  const path = [
    '/repo/packages/plugin/node_modules/.bin',
    '/repo/node_modules/.bin',
    '/home/u/.pi/agent/bin',
    '/usr/bin',
  ].join(':');
  const exists = (file: string) =>
    file.endsWith('/node_modules/.bin/pi') ||
    file === '/home/u/.pi/agent/bin/pi';
  assert.equal(findPi(path, exists), '/home/u/.pi/agent/bin/pi');
  assert.equal(findPi('/repo/node_modules/.bin', exists), 'pi');
});
