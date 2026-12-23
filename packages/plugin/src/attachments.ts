import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

/** A safe file name: no folders, no leading dots, nothing odd; never empty. */
export function safeName(name: string) {
  const base = basename(name.replaceAll('\\', '/'))
    .replace(/[^\w.\- ()[\]]+/g, '_')
    .replace(/^\.+/, '')
    .slice(-120);
  return base || 'file';
}

/** Writes a file attached to a web prompt where the agent can read it: `<tmp>/pimux/<session>/<n>-<name>`. */
export async function writeAttachment(
  sessionId: string,
  name: string,
  data: string,
) {
  const dir = join(tmpdir(), 'pimux', safeName(sessionId));
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${Date.now().toString(36)}-${safeName(name)}`);
  await writeFile(path, Buffer.from(data, 'base64'));
  return { path };
}
