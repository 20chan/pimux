import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Fzf } from 'fzf';

const MAX = 50;

// fzf's byLengthAsc (its types don't resolve under nodenext): shorter first among equal scores.
const shorter = (a: { item: string }, b: { item: string }) =>
  a.item.length - b.item.length;

/**
 * Folders on this machine for a path being typed (new session, moving a session): the entries of the folder before
 * the last `/`, ranked by fzf on what follows it (all, by name, when nothing does), as typed (`~/…` stays `~/…`) with a
 * trailing `/` to go on typing. A bare name is in the home folder; hidden folders only once a `.` is typed.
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
  const query = typed.slice(slash + 1);
  const dir = parent.startsWith('~/') ? join(home, parent.slice(2)) : parent;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const names: string[] = [];
  for (const e of entries) {
    const name = e.name;
    if (name.startsWith('.') && !query.startsWith('.')) {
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
  names.sort((a, b) => a.localeCompare(b));
  // As the prompt's `@` ranks a folder's entries.
  const ranked: string[] = query
    ? new Fzf(names, { limit: MAX, tiebreakers: [shorter] })
        .find(query)
        .map(({ item }: { item: string }) => item)
    : names.slice(0, MAX);
  return ranked.map((name) => `${parent}${name}/`);
}
