import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readWidget, readWidgets, WIDGET_MAX_BYTES } from '../src/widgets.ts';

async function widgets(files: Record<string, string>) {
  const dir = await mkdtemp(join(tmpdir(), 'pimux-widgets-'));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(dir, path, '..'), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  return dir;
}

test('widget folders: widget.html, an optional manifest, valid names only', async () => {
  const dir = await widgets({
    'chart/widget.html': '<p>chart</p>',
    'chart/widget.json': '{"title":"Chart","description":"p95"}',
    'bare/widget.html': '<p>bare</p>',
    'bare/widget.json': 'not json',
    'empty/notes.txt': 'no widget here',
    '.hidden/widget.html': '<p>x</p>',
  });
  const found = (await readWidgets(dir)).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  assert.deepEqual(
    found.map((w) => [w.name, w.title, w.description]),
    [
      ['bare', undefined, undefined],
      ['chart', 'Chart', 'p95'],
    ],
  );
  assert.deepEqual(await readWidgets(join(dir, 'missing')), []);
});

test('the hash follows the html and the manifest; too big is no widget', async () => {
  const dir = await widgets({ 'a/widget.html': '<p>1</p>' });
  const first = await readWidget(dir, 'a');
  await writeFile(join(dir, 'a', 'widget.json'), '{"title":"A"}');
  const titled = await readWidget(dir, 'a');
  assert.notEqual(first?.hash, titled?.hash);
  assert.equal((await readWidget(dir, 'a'))?.hash, titled?.hash);
  await writeFile(
    join(dir, 'a', 'widget.html'),
    'x'.repeat(WIDGET_MAX_BYTES + 1),
  );
  assert.equal(await readWidget(dir, 'a'), null);
});
