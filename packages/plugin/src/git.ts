import { execFile } from 'node:child_process';
import type { GitOp } from '@pi-aggregator/protocol';

const LOG_MAX = 100;
const PATCH_MAX = 400_000;
const TIMEOUT_MS = 15_000;
const HASH = /^[0-9a-f]{4,64}$/i;
const FIELD = '\x1f';
const RECORD = '\x1e';

/** git with fixed arguments, no shell, nothing from the repo's config that runs a program or rewrites output. */
function run(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile(
      'git',
      [
        '-C',
        cwd,
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.quotepath=off',
        '-c',
        'color.ui=false',
        ...args,
      ],
      {
        timeout: TIMEOUT_MS,
        maxBuffer: 16 * 1024 * 1024,
        env: {
          ...process.env,
          GIT_PAGER: 'cat',
          LC_ALL: 'C',
          GIT_TERMINAL_PROMPT: '0',
        },
      },
      (error, stdout, stderr) =>
        error
          ? reject(
              new Error(
                /not a git repository/i.test(stderr)
                  ? 'this folder is not a git repository'
                  : (stderr.trim() || error.message).slice(0, 500),
              ),
            )
          : resolve(stdout),
    ),
  );
}

const clip = (patch: string) =>
  patch.length > PATCH_MAX
    ? { patch: patch.slice(0, PATCH_MAX), truncated: true }
    : { patch, truncated: false };

const int = (v: unknown, fallback: number, max: number) =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0
    ? Math.min(v, max)
    : fallback;

/** `N files changed, X insertions(+), Y deletions(-)`, any part missing. */
export function parseShortstat(line: string) {
  const n = (re: RegExp) => Number(re.exec(line)?.[1] ?? 0);
  return {
    files: n(/(\d+) files? changed/),
    added: n(/(\d+) insertions?\(\+\)/),
    removed: n(/(\d+) deletions?\(-\)/),
  };
}

export function parseLog(out: string) {
  return out
    .split(RECORD)
    .map((r) => r.trim())
    .filter(Boolean)
    .map((record) => {
      const [head, ...rest] = record.split('\n');
      const [hash, short, author, date, subject] = head.split(FIELD);
      return {
        hash,
        short,
        author,
        date,
        subject,
        ...parseShortstat(rest.join(' ')),
      };
    });
}

export async function git(
  cwd: string,
  op: GitOp,
  args: Record<string, unknown>,
): Promise<unknown> {
  switch (op) {
    case 'log': {
      const limit = int(args.limit, 50, LOG_MAX);
      const skip = int(args.skip, 0, 1_000_000);
      const out = await run(cwd, [
        'log',
        `--skip=${skip}`,
        `-n${limit + 1}`,
        '--date=iso-strict',
        `--format=${RECORD}%H${FIELD}%h${FIELD}%an${FIELD}%aI${FIELD}%s`,
        '--shortstat',
      ]).catch((e: Error) => {
        // A repository without commits yet: an empty history.
        if (/does not have any commits/.test(e.message)) {
          return '';
        }
        throw e;
      });
      const commits = parseLog(out);
      return {
        branch: (
          await run(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '')
        ).trim(),
        commits: commits.slice(0, limit),
        more: commits.length > limit,
      };
    }
    case 'show': {
      const hash = String(args.hash ?? '');
      if (!HASH.test(hash)) {
        throw new Error('hash is a commit hash');
      }
      const out = await run(cwd, [
        'show',
        '--no-ext-diff',
        '--no-textconv',
        '-M',
        '--patch',
        `--format=%H${FIELD}%an${FIELD}%aI${FIELD}%B${RECORD}`,
        hash,
      ]);
      const end = out.indexOf(RECORD);
      const [full, author, date, message] = out.slice(0, end).split(FIELD);
      return {
        hash: full,
        author,
        date,
        message: message.trim(),
        ...clip(out.slice(end + 1).replace(/^\n+/, '')),
      };
    }
    case 'status': {
      const status = await run(cwd, [
        'status',
        '--porcelain=v1',
        '--branch',
        '--untracked-files=all',
      ]);
      const [branchLine, ...lines] = status.split('\n');
      const patch = await run(cwd, [
        'diff',
        'HEAD',
        '--no-ext-diff',
        '--no-textconv',
        '-M',
      ]).catch(() => run(cwd, ['diff', '--cached', '--no-ext-diff', '-M']));
      return {
        branch: branchLine.replace(/^## /, ''),
        files: lines
          .filter(Boolean)
          .map((l) => ({ code: l.slice(0, 2), path: l.slice(3) })),
        ...clip(patch),
      };
    }
    default:
      throw new Error(`unknown git op ${String(op)}`);
  }
}
