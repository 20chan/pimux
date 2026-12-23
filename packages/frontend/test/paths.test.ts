import assert from 'node:assert/strict';
import { test } from 'node:test';
import { homePath, shortPath } from '../src/lib/utils/paths.ts';

test('homePath shows home directories as ~', () => {
  assert.equal(homePath('/home/dev/repo/app'), '~/repo/app');
  assert.equal(homePath('/Users/kim/code'), '~/code');
  assert.equal(homePath('/root'), '~');
  assert.equal(homePath('/home/dev'), '~');
  assert.equal(homePath('/rootfs/x'), '/rootfs/x');
  assert.equal(homePath('/srv/home/dev'), '/srv/home/dev');
  assert.equal(shortPath('/home/dev/app'), '~/app');
});

test('linkParts: web links open, code paths are shown after the text', async () => {
  const { linkParts } = await import('../src/lib/utils/paths.ts');
  assert.deepEqual(linkParts('https://x.dev/a', 'docs'), {
    url: 'https://x.dev/a',
  });
  assert.deepEqual(linkParts('src/a.ts#L10', 'doSomething()'), {
    target: 'src/a.ts#L10',
  });
  assert.deepEqual(linkParts('file:///repo/a.ts', 'a'), {
    target: 'file:///repo/a.ts',
  });
  assert.deepEqual(linkParts('src/a.ts', 'src/a.ts'), {});
  // Never a link, only shown.
  assert.deepEqual(linkParts('javascript:alert(1)', 'x'), {
    target: 'javascript:alert(1)',
  });
  assert.deepEqual(linkParts('', 'x'), {});
});
