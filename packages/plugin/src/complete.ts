import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Fzf } from 'fzf';

const LIMIT = 30;
const COMMANDS_MAX = 500;
const WALK_MAX = 20_000;
const CACHE_MS = 15_000;
const SKIP = new Set([
  '.git',
  'node_modules',
  '.next',
  'dist',
  'build',
  'target',
  '.venv',
  '__pycache__',
]);

export interface FileSuggestion {
  /** The path relative to the session's folder; folders end with "/". */
  path: string;
  dir: boolean;
}

const cache = new Map<string, { at: number; paths: string[] }>();

function gitFiles(cwd: string): Promise<string[] | null> {
  return new Promise((resolve) =>
    execFile(
      'git',
      [
        '-C',
        cwd,
        '-c',
        'core.fsmonitor=false',
        'ls-files',
        '--cached',
        '--others',
        '--exclude-standard',
        '-z',
      ],
      { maxBuffer: 64 * 1024 * 1024, timeout: 10_000 },
      (error, stdout) =>
        resolve(error ? null : stdout.split('\0').filter(Boolean)),
    ),
  );
}

async function walk(cwd: string): Promise<string[]> {
  const out: string[] = [];
  const queue = [''];
  while (queue.length > 0 && out.length < WALK_MAX) {
    const rel = queue.shift() as string;
    const entries = await readdir(join(cwd, rel), {
      withFileTypes: true,
    }).catch(() => []);
    for (const e of entries) {
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) {
          queue.push(path);
        }
      } else {
        out.push(path);
      }
    }
  }
  return out;
}

/** Every file of the folder (git's view when it is a repository: ignored files left out), and every folder of them. */
async function entries(cwd: string): Promise<string[]> {
  const hit = cache.get(cwd);
  if (hit && Date.now() - hit.at < CACHE_MS) {
    return hit.paths;
  }
  const files = (await gitFiles(cwd)) ?? (await walk(cwd));
  const dirs = new Set<string>();
  for (const f of files) {
    for (let i = f.indexOf('/'); i >= 0; i = f.indexOf('/', i + 1)) {
      dirs.add(`${f.slice(0, i)}/`);
    }
  }
  const paths = [...dirs, ...files];
  cache.set(cwd, { at: Date.now(), paths });
  return paths;
}

// fzf's byLengthAsc (its types don't resolve under nodenext): shorter first among equal scores.
const shorter = <T>(
  a: { item: T },
  b: { item: T },
  selector: (v: T) => string,
) => selector(a.item).length - selector(b.item).length;

// One fzf index per file list (rebuilt with it): fzf's v2 algorithm, shorter paths first among equal scores.
const indexes = new WeakMap<string[], Fzf<string[]>>();
const indexOf = (paths: string[]) => {
  let index = indexes.get(paths);
  if (!index) {
    index = new Fzf(paths, { limit: LIMIT, tiebreakers: [shorter] });
    indexes.set(paths, index);
  }
  return index;
};

/**
 * Paths for `@`, ranked by fzf: a query with "/" searches that folder's own entries for what follows it; otherwise
 * every path.
 */
export async function completeFiles(
  cwd: string,
  query: string,
): Promise<FileSuggestion[]> {
  const paths = await entries(cwd);
  const slash = query.lastIndexOf('/');
  if (slash >= 0) {
    // A folder: its own entries, ranked by fzf on what follows its "/" (none typed yet: folders first, by name).
    const dir = query.slice(0, slash + 1);
    const rest = query.slice(slash + 1);
    const children = paths
      .filter(
        (p) =>
          p.startsWith(dir) &&
          p !== dir &&
          /^[^/]+\/?$/.test(p.slice(dir.length)),
      )
      .sort(
        (a, b) =>
          Number(b.endsWith('/')) - Number(a.endsWith('/')) ||
          a.localeCompare(b),
      );
    const ranked = rest
      ? new Fzf(children, {
          selector: (p: string) => p.slice(dir.length),
          limit: LIMIT,
          tiebreakers: [shorter],
        })
          .find(rest)
          .map(({ item }: { item: string }) => item)
      : children.slice(0, LIMIT);
    return ranked.map((p: string) => ({ path: p, dir: p.endsWith('/') }));
  }
  return indexOf(paths)
    .find(query)
    .map(({ item }: { item: string }) => ({
      path: item,
      dir: item.endsWith('/'),
    }));
}

export interface CommandSuggestion {
  name: string;
  description?: string;
  source: string;
}

/** pi's commands (extension commands, prompt templates, skills) whose name matches `query`. */
export function completeCommands(
  commands: { name: string; description?: string; source: string }[],
  query: string,
): CommandSuggestion[] {
  // An empty query is the whole list: the web keeps it and filters it as one types.
  const fzf = new Fzf(commands, {
    selector: (c: { name: string }) => c.name,
    limit: query ? LIMIT : COMMANDS_MAX,
    tiebreakers: [shorter],
  });
  return fzf
    .find(query)
    .map(({ item: c }: { item: (typeof commands)[number] }) => ({
      name: c.name,
      description: c.description,
      source: c.source,
    }));
}
