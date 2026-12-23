import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  checkSource,
  listPackages,
  setPackageEnabled,
} from '../src/packages.ts';

test('packages turn off and on in settings.json, everything else kept', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pimux-pkg-'));
  try {
    await writeFile(
      join(dir, 'settings.json'),
      JSON.stringify({
        defaultModel: 'x',
        packages: [
          'npm:pi-foo',
          { source: 'npm:pi-bar', skills: [] },
          'git:github.com/someone/pimux',
        ],
      }),
    );
    assert.deepEqual(
      (await listPackages(dir)).map((p) => [
        p.source,
        p.enabled,
        p.filtered,
        p.pimux,
      ]),
      [
        ['npm:pi-foo', true, false, false],
        ['npm:pi-bar', true, true, false],
        ['git:github.com/someone/pimux', true, false, true],
      ],
    );
    await setPackageEnabled(dir, 'npm:pi-foo', false);
    const settings = JSON.parse(
      await readFile(join(dir, 'settings.json'), 'utf8'),
    );
    assert.equal(settings.defaultModel, 'x');
    assert.deepEqual(settings.packages[0], {
      source: 'npm:pi-foo',
      extensions: [],
      skills: [],
      prompts: [],
      themes: [],
    });
    assert.equal((await listPackages(dir))[0].enabled, false);
    await setPackageEnabled(dir, 'npm:pi-foo', true);
    assert.equal(
      JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8'))
        .packages[0],
      'npm:pi-foo',
    );
    await assert.rejects(
      setPackageEnabled(dir, 'npm:nope', false),
      /no package npm:nope/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a source is one package, never an option or several lines', () => {
  assert.equal(checkSource(' npm:pi-foo '), 'npm:pi-foo');
  for (const bad of ['', '--force', 'a\nb', 'x'.repeat(501), 5]) {
    assert.throws(() => checkSource(bad), /source is one package/);
  }
});
