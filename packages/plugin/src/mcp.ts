import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export type Exposure = 'codemode' | 'deferred' | 'direct' | 'hidden';
const EXPOSURES = new Set<string>(['codemode', 'deferred', 'direct', 'hidden']);
export type McpState =
  'connected' | 'connecting' | 'needs-auth' | 'failed' | 'disconnected';

/** One MCP server of this pi, as the web's info tab lists it (pi's `/mcp`). */
export interface McpServerInfo {
  name: string;
  kind: 'stdio' | 'http';
  transport: string;
  source: 'user' | 'project';
  exposure: Exposure;
  enabled: boolean;
  state?: McpState;
  tools: number;
  error?: string;
  oauth?: boolean;
}

type Entry = Record<string, unknown>;
interface Configured {
  entry: Entry;
  source: 'user' | 'project';
  /** Where on/off and exposure are saved: the project's file when it has an entry for the server, else the user's. */
  file: string;
}

/** Server names as pi allows them; anything else from the web is refused. */
export const SERVER_NAME = /^[A-Za-z0-9_-]{1,100}$/;

async function readServers(file: string): Promise<Record<string, Entry>> {
  try {
    const json = JSON.parse(await readFile(file, 'utf8'));
    return (json?.mcpServers ?? {}) as Record<string, Entry>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {};
    }
    throw new Error(`can't read ${file}: ${(error as Error).message}`);
  }
}

/**
 * The servers pi configures here (docs/mcp.md): `~/.pi/agent/mcp.json`, then the project's `.pi/mcp.json` once trusted.
 * A project entry with `command`, `url` or `type` replaces the user's; one without only overrides enabled and exposure.
 */
export async function mcpConfig(
  agentDir: string,
  cwd: string,
  projectTrusted: boolean,
) {
  const userFile = join(agentDir, 'mcp.json');
  const projectFile = join(cwd, '.pi', 'mcp.json');
  const servers = new Map<string, Configured>();
  for (const [name, entry] of Object.entries(await readServers(userFile))) {
    servers.set(name, { entry, source: 'user', file: userFile });
  }
  if (projectTrusted) {
    for (const [name, entry] of Object.entries(
      await readServers(projectFile),
    )) {
      const replaces = 'command' in entry || 'url' in entry || 'type' in entry;
      const user = servers.get(name);
      servers.set(
        name,
        replaces || !user
          ? { entry, source: 'project', file: projectFile }
          : {
              entry: { ...user.entry, ...entry },
              source: 'user',
              file: projectFile,
            },
      );
    }
  }
  return servers;
}

/** The parts of an entry the web shows (never its env, headers or tokens). */
export function describe(name: string, { entry, source }: Configured) {
  const http = typeof entry.url === 'string';
  const headers = (entry.headers ?? {}) as Record<string, unknown>;
  const exposure = String(entry.exposure ?? 'codemode').replace(
    'codemode-deferred',
    'codemode',
  );
  return {
    name,
    kind: http ? 'http' : 'stdio',
    transport: http
      ? String(entry.url)
      : [entry.command, ...((entry.args as unknown[]) ?? [])]
          .map(String)
          .join(' '),
    source,
    exposure: (EXPOSURES.has(exposure) ? exposure : 'codemode') as Exposure,
    enabled: entry.enabled !== false,
    // pi signs in with OAuth only when neither an Authorization header nor `auth` is set.
    oauth:
      http &&
      !entry.auth &&
      !Object.keys(headers).some((h) => h.toLowerCase() === 'authorization'),
  } satisfies Omit<McpServerInfo, 'tools'>;
}

/**
 * pi's `/mcp` status outside its terminal UI (the MCP extension's formatStatus): one `name: state[, N tools] (exposure)`
 * line per server, an error indented under it, then `config error:` and `overridden:` lines.
 */
export function parseStatus(text: string) {
  const states = new Map<
    string,
    { state?: McpState; tools: number; error?: string; enabled: boolean }
  >();
  const errors: string[] = [];
  let last: { error?: string } | undefined;
  for (const line of text.split('\n')) {
    if (line.startsWith('    ') && last) {
      last.error = last.error
        ? `${last.error}\n${line.slice(4)}`
        : line.slice(4);
      continue;
    }
    if (line.startsWith('config error: ') || line.startsWith('overridden: ')) {
      errors.push(line);
      last = undefined;
      continue;
    }
    const m = /^([A-Za-z0-9_-]+): (.*) \(([\w-]+)\)$/.exec(line);
    if (!m) {
      continue;
    }
    const [, name, rest] = m;
    const tools = Number(/, (\d+) tools$/.exec(rest)?.[1] ?? 0);
    const word = rest.replace(/, \d+ tools$/, '');
    const state: McpState | undefined = word.startsWith('needs sign-in')
      ? 'needs-auth'
      : word.startsWith('disconnected')
        ? 'disconnected'
        : word === 'connected' || word === 'failed'
          ? word
          : word === 'disabled'
            ? undefined
            : 'connecting';
    const info = { state, tools, enabled: word !== 'disabled' };
    states.set(name, info);
    last = info as { error?: string };
  }
  return { states, errors };
}

/** Whether a notice is pi's /mcp status (and not another extension's notice meanwhile). */
export const isMcpStatus = (message: string) =>
  message.startsWith('No MCP servers configured') ||
  message
    .split('\n')
    .some(
      (l) =>
        /^[A-Za-z0-9_-]+: .* \([\w-]+\)$/.test(l) ||
        l.startsWith('config error: ') ||
        l.startsWith('overridden: '),
    );

/** pi's tool names for a server's tools: `mcp__<server>__<tool>`, other characters than letters, digits and `_` as `_`. */
export const toolPrefix = (server: string) =>
  `mcp__${server.replace(/[^A-Za-z0-9_]/g, '_')}__`;

/** Saves `enabled` or `exposure` into the server's entry in `file`, keeping the rest of the file. */
export async function saveServer(file: string, name: string, patch: Entry) {
  let json: { mcpServers?: Record<string, Entry> } & Record<string, unknown> =
    {};
  try {
    json = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new Error(`can't read ${file}: ${(error as Error).message}`);
    }
  }
  const servers = json.mcpServers ?? {};
  servers[name] = { ...(servers[name] ?? {}), ...patch };
  // shortcut: rewritten whole with 2-space indentation (its own formatting is lost); upgrade if people keep hand-formatted files.
  const temp = `${file}.pimux-${process.pid}`;
  await writeFile(
    temp,
    `${JSON.stringify({ ...json, mcpServers: servers }, null, 2)}\n`,
  );
  await rename(temp, file);
}

export function checkExposure(value: unknown): Exposure {
  if (typeof value !== 'string' || !EXPOSURES.has(value)) {
    throw new Error('exposure is codemode, deferred, direct or hidden');
  }
  return value as Exposure;
}
