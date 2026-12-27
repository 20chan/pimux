import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const MAX = 50;

/**
 * Folders on this machine for a path being typed (new session, moving a session): the entries of the folder before
 * the last `/` that start with what follows it, case-insensitively, as typed (`~/…` stays `~/…`) with a trailing `/`
 * to go on typing. A bare name is in the home folder; hidden folders only once a `.` is typed.
 */
export async function listDirs(
  input: string,
  home = homedir(),
): Promise<string[]> {
  let typed = input.trim();
  if (typed === '' || typed === '~') {
    typed = '~/';
  } else if (!typed.startsWith('/') && !typed.startsWith('~/')) {
    typed = `~/${typed}`;
  }
  const slash = typed.lastIndexOf('/');
  const parent = typed.slice(0, slash + 1);
  const prefix = typed.slice(slash + 1).toLowerCase();
  const dir = parent.startsWith('~/') ? join(home, parent.slice(2)) : parent;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const names: string[] = [];
  for (const e of entries) {
    const name = e.name;
    if (
      !name.toLowerCase().startsWith(prefix) ||
      (name.startsWith('.') && !prefix.startsWith('.'))
    ) {
      continue;
    }
    // A link to a folder counts as one.
    const folder =
      e.isDirectory() ||
      (e.isSymbolicLink() &&
        (await stat(join(dir, name)).catch(() => null))?.isDirectory());
    if (folder) {
      names.push(name);
    }
  }
  return names
    .sort((a, b) => a.localeCompare(b))
    .slice(0, MAX)
    .map((name) => `${parent}${name}/`);
}
