import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { moveSession, sessionDirFor } from '../src/sessions.ts';

test("moveSession: the header gets the new cwd, the rest stays, the file goes to pi's folder for it", async () => {
  const agent = await mkdtemp(join(tmpdir(), 'pimux-move-'));
  const from = join(agent, 'sessions', '--old-place--');
  await mkdir(from, { recursive: true });
  const file = join(from, '2026-12-27T00-00-00-000Z_abc.jsonl');
  const header = {
    type: 'session',
    version: 3,
    id: 'abc',
    timestamp: 't',
    cwd: '/old/place',
  };
  const rest = `${JSON.stringify({ type: 'message', id: 'm1', message: { role: 'user', content: 'hi' } })}\n`;
  await writeFile(file, `${JSON.stringify(header)}\n${rest}`);

  const moved = await moveSession(agent, file, '/home/me/new place');
  assert.equal(
    sessionDirFor(agent, '/home/me/new place'),
    join(agent, 'sessions', '--home-me-new place--'),
  );
  assert.equal(
    moved.file,
    join(
      sessionDirFor(agent, '/home/me/new place'),
      '2026-12-27T00-00-00-000Z_abc.jsonl',
    ),
  );
  assert.equal(moved.from, '/old/place');
  const [first, ...others] = (await readFile(moved.file, 'utf8')).split('\n');
  assert.deepEqual(JSON.parse(first), { ...header, cwd: '/home/me/new place' });
  assert.equal(`${others.join('\n')}`, rest);
  assert.deepEqual(await readdir(from), [], 'the old file is gone');
  await assert.rejects(
    moveSession(agent, moved.file.replace('abc', 'none'), '/x'),
    /ENOENT/,
  );
});
