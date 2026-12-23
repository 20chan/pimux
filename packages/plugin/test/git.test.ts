import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { git, parseShortstat } from '../src/git.ts';

test('shortstat lines, any part missing', () => {
  assert.deepEqual(
    parseShortstat(' 3 files changed, 10 insertions(+), 2 deletions(-)'),
    { files: 3, added: 10, removed: 2 },
  );
  assert.deepEqual(parseShortstat(' 1 file changed, 1 deletion(-)'), {
    files: 1,
    added: 0,
    removed: 1,
  });
});

test('log, show and status in a real repository; refusals', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pimux-git-'));
  const sh = (...args: string[]) =>
    execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' });
  try {
    sh('init', '-q', '-b', 'main');
    sh('config', 'user.name', 'Alex');
    sh('config', 'user.email', 'alex@example.com');
    await writeFile(join(dir, 'a.txt'), 'one\ntwo\n');
    sh('add', '.');
    sh('commit', '-q', '-m', 'first\n\nwith a body');
    await writeFile(join(dir, 'a.txt'), 'one\n2\nthree\n');
    sh('commit', '-q', '-am', 'second');
    await writeFile(join(dir, 'a.txt'), 'one\n2\nthree\nfour\n');
    await writeFile(join(dir, 'new.txt'), 'x\n');

    const log = (await git(dir, 'log', { limit: 1 })) as {
      branch: string;
      commits: {
        subject: string;
        added: number;
        removed: number;
        hash: string;
      }[];
      more: boolean;
    };
    assert.equal(log.branch, 'main');
    assert.equal(log.commits.length, 1);
    assert.equal(log.more, true);
    assert.deepEqual(
      [log.commits[0].subject, log.commits[0].added, log.commits[0].removed],
      ['second', 2, 1],
    );

    const first = (
      (await git(dir, 'log', { skip: 1 })) as { commits: { hash: string }[] }
    ).commits[0];
    const shown = (await git(dir, 'show', { hash: first.hash })) as {
      message: string;
      patch: string;
      author: string;
    };
    assert.equal(shown.message, 'first\n\nwith a body');
    assert.equal(shown.author, 'Alex');
    assert.match(shown.patch, /^diff --git a\/a.txt b\/a.txt/);
    assert.match(shown.patch, /\n\+two\n/);

    const status = (await git(dir, 'status', {})) as {
      branch: string;
      files: { code: string; path: string }[];
      patch: string;
    };
    assert.equal(status.branch, 'main');
    assert.deepEqual(status.files.map((f) => [f.code, f.path]).sort(), [
      [' M', 'a.txt'],
      ['??', 'new.txt'],
    ]);
    assert.match(status.patch, /\n\+four\n/);

    await assert.rejects(
      git(dir, 'show', { hash: 'HEAD; rm -rf /' }),
      /hash is a commit hash/,
    );
    await assert.rejects(git(tmpdir(), 'log', {}), /not a git repository/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
