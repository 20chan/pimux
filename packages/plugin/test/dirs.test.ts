import assert from 'node:assert/strict';
import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { listDirs } from '../src/dirs.ts';

test('listDirs: folders under what is typed, as typed, hidden ones only once a dot is typed', async () => {
  const home = await mkdtemp(join(tmpdir(), 'pimux-dirs-'));
  for (const d of [
    'repo/pimux',
    'repo/pi-aggregator',
    'repo/Other',
    'repo/.hidden',
    'docs',
  ]) {
    await mkdir(join(home, d), { recursive: true });
  }
  await writeFile(join(home, 'repo/pi-notes.txt'), '');
  await symlink(join(home, 'docs'), join(home, 'repo/pi-docs'));
  assert.deepEqual(await listDirs('~/repo/pi', home), [
    '~/repo/pi-aggregator/',
    '~/repo/pi-docs/',
    '~/repo/pimux/',
  ]);
  assert.deepEqual(await listDirs('~/repo/', home), [
    '~/repo/Other/',
    '~/repo/pi-aggregator/',
    '~/repo/pi-docs/',
    '~/repo/pimux/',
  ]);
  assert.deepEqual(await listDirs('~/repo/.', home), ['~/repo/.hidden/']);
  assert.deepEqual(await listDirs('rep', home), ['~/repo/']);
  assert.deepEqual(await listDirs('', home), ['~/docs/', '~/repo/']);
  assert.deepEqual(await listDirs(`${home}/repo/o`, home), [
    `${home}/repo/Other/`,
  ]);
  assert.deepEqual(await listDirs('~/missing/x', home), []);
});
