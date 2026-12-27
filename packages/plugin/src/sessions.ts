import { accessSync, constants, createReadStream, statSync } from 'node:fs';
import {
  mkdir,
  readdir,
  readFile,
  readlink,
  rename,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { basename, delimiter, join, sep } from 'node:path';
import {
  type ImportedSession,
  MAX_FRAME_BYTES,
  type PiEntry,
  type ResumableSession,
} from '@pi-aggregator/protocol';
import { firstUserText } from './mirror.ts';
import { sanitizeEntry } from './sanitize.ts';

/**
 * The first `pi` on PATH outside node_modules. Run through pnpm, PATH starts with this repo's
 * node_modules/.bin, whose pi is the dev dependency: a different version from the user's install,
 * which their extensions may not work with.
 */
export function findPi(
  pathEnv: string,
  isExecutable = (file: string) => {
    try {
      accessSync(file, constants.X_OK);
      return statSync(file).isFile();
    } catch {
      return false;
    }
  },
) {
  for (const dir of pathEnv.split(delimiter)) {
    if (
      dir &&
      !dir.split(sep).includes('node_modules') &&
      isExecutable(join(dir, 'pi'))
    ) {
      return join(dir, 'pi');
    }
  }
  return 'pi';
}

export type Scan = Omit<ResumableSession, 'file' | 'modifiedAt'>;

// pi writes `"timestamp":"…","message":{"role":"…"` near the start of every message line: read
// from the head, so big tool results aren't parsed.
const MESSAGE_HEAD = /"timestamp":"([^"]+)","message":\{"role":"(\w+)"/;

/** One pass over a session file: header, first prompt as title, prompt count, active time. */
export async function scanSession(file: string): Promise<Scan | null> {
  let scan: Scan | null = null;
  let valid = true;
  let rest = '';
  let lastLine = '';
  let activeMs = 0;
  // The open run: its prompt's time and its last reply or tool result.
  let run: { start: number; end: number } | null = null;
  const closeRun = () => {
    if (run) {
      activeMs += Math.max(0, run.end - run.start);
    }
  };
  const onLine = (line: string) => {
    if (!scan) {
      const header = parseLine(line);
      if (header?.type !== 'session' || typeof header.id !== 'string') {
        valid = false;
        return;
      }
      scan = {
        id: header.id,
        cwd: String(header.cwd ?? ''),
        createdAt:
          typeof header.timestamp === 'string' ? header.timestamp : undefined,
        prompts: 0,
      };
      return;
    }
    if (line.trim()) {
      lastLine = line;
    }
    const head = MESSAGE_HEAD.exec(line.slice(0, 400));
    const at = head ? Date.parse(head[1]) : Number.NaN;
    if (head?.[2] === 'user' && !Number.isNaN(at)) {
      closeRun();
      run = { start: at, end: at };
    } else if (
      run &&
      (head?.[2] === 'assistant' || head?.[2] === 'toolResult') &&
      !Number.isNaN(at)
    ) {
      run.end = Math.max(run.end, at);
    }
    // Only parse lines that can be a user message; most lines are big tool results.
    if (!line.includes('"user"')) {
      return;
    }
    const record = parseLine(line);
    const text =
      record?.type === 'message' ? firstUserText(record.message) : undefined;
    if (
      text !== undefined ||
      (record?.message as { role?: string })?.role === 'user'
    ) {
      scan.prompts++;
      scan.title ??= text;
    }
  };
  for await (const chunk of createReadStream(file, { encoding: 'utf8' })) {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) {
      onLine(line);
      if (!valid) {
        return null;
      }
    }
  }
  if (rest) {
    onLine(rest);
  }
  closeRun();
  const result = valid ? (scan as Scan | null) : null;
  if (result) {
    result.activeMs = activeMs;
  }
  const lastId = lastLine && parseLine(lastLine)?.id;
  if (result && typeof lastId === 'string') {
    result.lastEntryId = lastId;
  }
  return result;
}

/** Entries per import page, by size: the whole session in one frame hit MAX_FRAME_BYTES. */
export const IMPORT_PAGE_BYTES = 4 * 1024 * 1024;

export async function readSession(
  file: string,
  start = 0,
  maxBytes = IMPORT_PAGE_BYTES,
): Promise<ImportedSession> {
  const lines = (await readFile(file, 'utf8')).split('\n');
  const header = parseLine(lines[0] ?? '');
  if (header?.type !== 'session' || typeof header.id !== 'string') {
    throw new Error('not a pi session file');
  }
  const session: ImportedSession['session'] = {
    id: header.id,
    cwd: String(header.cwd ?? ''),
    createdAt:
      typeof header.timestamp === 'string' ? header.timestamp : undefined,
  };
  const entries: PiEntry[] = [];
  for (const line of lines.slice(1)) {
    const record = parseLine(line) as PiEntry | null;
    if (!record || typeof record.id !== 'string') {
      continue;
    }
    if (record.type === 'model_change') {
      session.model = `${record.provider}/${record.modelId}`;
    } else if (record.type === 'thinking_level_change') {
      session.thinking = String(record.thinkingLevel);
    } else if (record.type === 'session_info') {
      session.name = (record.name as string | undefined) || undefined;
    }
    session.title ??=
      record.type === 'message' ? firstUserText(record.message) : undefined;
    entries.push(sanitizeEntry(record));
  }
  // pi's leaf after loading a file is its last entry.
  session.leafId = entries.at(-1)?.id ?? null;

  const page: PiEntry[] = [];
  let bytes = 0;
  let end = start;
  for (; end < entries.length; end++) {
    const size = Buffer.byteLength(JSON.stringify(entries[end]));
    if (size > MAX_FRAME_BYTES - 64 * 1024) {
      throw new Error(
        `entry ${entries[end].id} is too large to import (${Math.round(size / 2 ** 20)} MB)`,
      );
    }
    if (page.length > 0 && bytes + size > maxBytes) {
      break;
    }
    page.push(entries[end]);
    bytes += size;
  }
  return { session, entries: page, next: end < entries.length ? end : null };
}

function parseLine(line: string): Record<string, unknown> | null {
  try {
    return line.trim() ? JSON.parse(line) : null;
  } catch {
    return null;
  }
}

/**
 * pi processes not started by this daemon whose working directory is `cwd` (pi sets its process title
 * to "pi"). Linux only; elsewhere there's no check. pi keeps no session file open, so this is a guess.
 */
export async function piProcessesIn(
  cwd: string,
  exclude: Set<number | undefined>,
) {
  if (process.platform !== 'linux') {
    return [];
  }
  const found: number[] = [];
  for (const name of await readdir('/proc').catch(() => [])) {
    const pid = Number(name);
    if (!Number.isInteger(pid) || exclude.has(pid) || pid === process.pid) {
      continue;
    }
    try {
      const argv0 = (await readFile(`/proc/${pid}/cmdline`, 'utf8'))
        .split('\0')[0]
        .trim();
      if (
        basename(argv0) === 'pi' &&
        (await readlink(`/proc/${pid}/cwd`)) === cwd
      ) {
        found.push(pid);
      }
    } catch {
      // gone, or not ours to inspect
    }
  }
  return found;
}

/** pi's folder for a directory's sessions (session-manager's getDefaultSessionDir): `--` the path with `/` as `-` `--`. */
export const sessionDirFor = (agentDir: string, cwd: string) =>
  join(
    agentDir,
    'sessions',
    `--${cwd.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`,
  );

/**
 * Moves a session to another working directory, as pi records it: the `cwd` of its header (the first line), and the
 * file into pi's folder for that directory, so `--continue` and the picker find it there. History and id stay. The new
 * file is written whole before the old one goes. Not while a pi has it open (it would write on).
 */
export async function moveSession(agentDir: string, file: string, cwd: string) {
  const text = await readFile(file, 'utf8');
  const end = text.indexOf('\n');
  const header = JSON.parse(end < 0 ? text : text.slice(0, end)) as {
    type?: string;
    cwd?: string;
  };
  if (header.type !== 'session') {
    throw new Error('not a pi session file (no session header)');
  }
  const from = header.cwd;
  header.cwd = cwd;
  const dir = sessionDirFor(agentDir, cwd);
  await mkdir(dir, { recursive: true });
  const target = join(dir, basename(file));
  const temp = `${target}.pimux-${process.pid}`;
  await writeFile(
    temp,
    JSON.stringify(header) + (end < 0 ? '\n' : text.slice(end)),
  );
  await rename(temp, target);
  if (target !== file) {
    await unlink(file);
  }
  return { file: target, from, cwd };
}
