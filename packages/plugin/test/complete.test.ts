import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { completeCommands, completeFiles } from '../src/complete.ts';

test('file completion: fuzzy over the folder, and a folder lists its entries, folders first', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pimux-complete-'));
  try {
    await mkdir(join(dir, 'src/widgets'), { recursive: true });
    await mkdir(join(dir, 'node_modules/x'), { recursive: true });
    await writeFile(join(dir, 'src/widgets/card.ts'), '');
    await writeFile(join(dir, 'src/index.ts'), '');
    await writeFile(join(dir, 'README.md'), '');
    await writeFile(join(dir, 'node_modules/x/card.ts'), '');
    const card = await completeFiles(dir, 'card');
    assert.equal(card[0].path, 'src/widgets/card.ts');
    assert.ok(
      !card.some((s) => s.path.startsWith('node_modules')),
      'skips node_modules',
    );
    assert.deepEqual(
      (await completeFiles(dir, 'src/')).map((s) => [s.path, s.dir]),
      [
        ['src/widgets/', true],
        ['src/index.ts', false],
      ],
    );
    assert.deepEqual(
      (await completeFiles(dir, 'src/in')).map((s) => s.path),
      ['src/index.ts'],
    );
    // fzf inside the folder: not only names starting with it.
    assert.deepEqual(
      (await completeFiles(dir, 'src/dx')).map((s) => s.path),
      ['src/index.ts'],
    );
    assert.deepEqual(
      (await completeFiles(dir, 'src/wdg')).map((s) => s.path),
      ['src/widgets/'],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('command completion: prefix matches before the rest', () => {
  const commands = [
    { name: 'skill:pimux-widgets', source: 'skill' },
    { name: 'pimux', description: 'pimux login, status…', source: 'extension' },
    { name: 'review', source: 'prompt' },
  ];
  assert.deepEqual(
    completeCommands(commands, 'pim').map((c) => c.name),
    ['pimux', 'skill:pimux-widgets'],
  );
  assert.equal(completeCommands(commands, '').length, 3);
});

test('command completion: an empty query is the whole list, past the 30 a query gets', () => {
  const many = Array.from({ length: 45 }, (_, i) => ({
    name: `cmd${i}`,
    source: 'prompt',
  }));
  assert.equal(completeCommands(many, '').length, 45);
  assert.equal(completeCommands(many, 'cmd').length, 30);
});
