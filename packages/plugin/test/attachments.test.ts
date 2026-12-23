import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { safeName, writeAttachment } from '../src/attachments.ts';

test('attachment names stay inside their folder', () => {
  assert.equal(safeName('report.pdf'), 'report.pdf');
  assert.equal(safeName('../../etc/passwd'), 'passwd');
  assert.equal(safeName('..\\\\..\\\\win.ini'), 'win.ini');
  assert.equal(safeName('.env'), 'env');
  assert.equal(safeName('a b/c?d*e.txt'), 'c_d_e.txt');
  assert.equal(safeName('...'), 'file');
});

test('an attachment is written under the session folder in tmp', async () => {
  const { path } = await writeAttachment(
    's-1',
    'notes.txt',
    Buffer.from('hello').toString('base64'),
  );
  try {
    assert.ok(path.startsWith(join(tmpdir(), 'pimux', 's-1')), path);
    assert.ok(path.endsWith('-notes.txt'));
    assert.equal(await readFile(path, 'utf8'), 'hello');
  } finally {
    await rm(join(tmpdir(), 'pimux', 's-1'), { recursive: true, force: true });
  }
});
