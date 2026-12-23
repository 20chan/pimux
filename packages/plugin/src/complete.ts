import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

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

/** How well `query` matches `text` as a subsequence: higher is better, null when it doesn't. */
export function fuzzy(query: string, text: string): number | null {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (!q) {
    return 0;
  }
  let score = 0;
  let at = -1;
  for (const ch of q) {
    const next = t.indexOf(ch, at + 1);
    if (next < 0) {
      return null;
    }
    // Consecutive letters and letters after a separator count more.
    score += next === at + 1 ? 3 : 1;
    if (next === 0 || '/._-'.includes(t[next - 1])) {
      score += 2;
    }
    at = next;
  }
  return score - t.length * 0.01;
}

/**
 * Paths for `@`: a query with "/" lists that folder's entries starting with the rest (folders first); otherwise a
 * fuzzy match over every path, a match in the file's own name ranking first.
 */
export async function completeFiles(
  cwd: string,
  query: string,
): Promise<FileSuggestion[]> {
  const paths = await entries(cwd);
  const slash = query.lastIndexOf('/');
  if (slash >= 0) {
    const dir = query.slice(0, slash + 1);
    const rest = query.slice(slash + 1).toLowerCase();
    return paths
      .filter((p) => p.startsWith(dir) && p !== dir)
      .map((p) => ({ p, tail: p.slice(dir.length) }))
      .filter(
        ({ tail }) =>
          /^[^/]+\/?$/.test(tail) && tail.toLowerCase().startsWith(rest),
      )
      .sort(
        (a, b) =>
          Number(b.tail.endsWith('/')) - Number(a.tail.endsWith('/')) ||
          a.tail.localeCompare(b.tail),
      )
      .slice(0, LIMIT)
      .map(({ p }) => ({ path: p, dir: p.endsWith('/') }));
  }
  const scored: { path: string; score: number }[] = [];
  for (const path of paths) {
    const base = path.replace(/\/$/, '').split('/').at(-1) ?? path;
    const inName = fuzzy(query, base);
    const inPath = inName === null ? fuzzy(query, path) : null;
    if (inName !== null || inPath !== null) {
      scored.push({
        path,
        score: inName !== null ? inName + 10 : (inPath as number),
      });
    }
  }
  return scored
    .sort((a, b) => b.score - a.score || a.path.length - b.path.length)
    .slice(0, LIMIT)
    .map(({ path }) => ({ path, dir: path.endsWith('/') }));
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
  return (
    commands
      .map((c) => ({ c, score: fuzzy(query, c.name) }))
      .filter((x) => x.score !== null)
      .sort(
        (a, b) =>
          Number(b.c.name.startsWith(query)) -
            Number(a.c.name.startsWith(query)) ||
          (b.score as number) - (a.score as number) ||
          a.c.name.localeCompare(b.c.name),
      )
      // An empty query is the whole list: the web keeps it and filters it as one types.
      .slice(0, query ? LIMIT : COMMANDS_MAX)
      .map(({ c }) => ({
        name: c.name,
        description: c.description,
        source: c.source,
      }))
  );
}
