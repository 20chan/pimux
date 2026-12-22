import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const REPO = resolve(import.meta.dirname, '../../../..');

/** AGG_E2E_DIST=1 tests the bundled package (run `pnpm build` first) instead of the sources. */
const DIST = Boolean(process.env.AGG_E2E_DIST);
const PLUGIN_DIR = join(REPO, 'packages/plugin', DIST ? 'dist' : 'src');
export const PLUGIN_ENTRY = join(PLUGIN_DIR, DIST ? 'index.js' : 'index.ts');
export const HOST_ENTRY = join(PLUGIN_DIR, DIST ? 'host.js' : 'host.ts');
// Run from inside a pi the host daemon started, these would make every test pi claim that daemon.
delete process.env.PI_AGG_DAEMON;
delete process.env.PI_AGG_PLUGIN;

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function waitFor<T>(
  what: string,
  fn: () => Promise<T | undefined | null | false>,
  timeoutMs = 15_000,
): Promise<T> {
  const until = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < until) {
    try {
      const v = await fn();
      if (v) {
        return v;
      }
    } catch (e) {
      last = e;
    }
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${last}` : ''}`);
}

/** Aggregator.Api on a temp db with dev login. Build it first (dotnet build). */
const MASTER_KEY = Buffer.alloc(32, 7).toString('base64');
// Login settings shared by the test server and its CLI, as inside one container.
const AUTH_ENV = {
  ENABLE_AUTH_PASSWORD: '1',
  AUTH_USERNAME: 'admin',
  AUTH_PASSWORD: 'admin-password',
};

/** The server binary's CLI (`user set-password ...`) against a test server's database. */
export function serverCli(dbDir: string, args: string[], input: string) {
  return spawnSync(
    'dotnet',
    ['run', '--no-build', '--no-launch-profile', '--', ...args],
    {
      cwd: join(REPO, 'src/Aggregator.Api'),
      env: {
        ...process.env,
        ...AUTH_ENV,
        AGG_DB_DIR: dbDir,
        AGG_MASTER_KEY: MASTER_KEY,
      },
      input,
      encoding: 'utf8',
    },
  );
}

export async function startServer(port: number) {
  // A leftover server from a crashed run would otherwise answer the readiness check below.
  if (
    await fetch(`http://127.0.0.1:${port}/api/me`).then(
      () => true,
      () => false,
    )
  ) {
    throw new Error(`port ${port} is already in use (leftover test server?)`);
  }
  const dbDir = await mkdtemp(join(tmpdir(), 'agg-e2e-db-'));
  const proc = spawn(
    'dotnet',
    [
      'run',
      '--no-build',
      '--no-launch-profile',
      '--urls',
      `http://127.0.0.1:${port}`,
    ],
    {
      cwd: join(REPO, 'src/Aggregator.Api'),
      env: {
        ...process.env,
        ASPNETCORE_ENVIRONMENT: 'Development',
        AGG_DEV_LOGIN: '1',
        ...AUTH_ENV,
        AGG_DB_DIR: dbDir,
        AGG_MASTER_KEY: MASTER_KEY,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let log = '';
  proc.stdout?.on('data', (d) => {
    log += d;
  });
  proc.stderr?.on('data', (d) => {
    log += d;
  });
  const url = `http://127.0.0.1:${port}`;
  await waitFor(
    'server',
    async () => (await fetch(`${url}/api/me`)).status === 401,
    60_000,
  );
  return { url, proc, dbDir, log: () => log };
}

/** A browser stand-in: cookie jar + the CSRF header. */
export class Web {
  cookie = '';
  readonly url: string;
  constructor(url: string) {
    this.url = url;
  }

  async login(name: string) {
    const resp = await fetch(`${this.url}/api/auth/dev-login?name=${name}`, {
      redirect: 'manual',
    });
    this.cookie = (resp.headers.get('set-cookie') ?? '').split(';')[0];
  }

  /** Status of POST /api/auth/password; on 204 the session cookie is kept. */
  async passwordLogin(username: string, password: string) {
    const resp = await fetch(`${this.url}/api/auth/password`, {
      method: 'POST',
      headers: {
        'X-Requested-With': 'agg',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ username, password }),
    });
    if (resp.status === 204) {
      this.cookie = (resp.headers.get('set-cookie') ?? '').split(';')[0];
    }
    return resp.status;
  }

  async req<T = unknown>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const resp = await fetch(`${this.url}${path}`, {
      method,
      headers: {
        cookie: this.cookie,
        'X-Requested-With': 'agg',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await resp.text();
    if (!resp.ok) {
      throw new Error(`${method} ${path}: ${resp.status} ${text}`);
    }
    return (text ? JSON.parse(text) : undefined) as T;
  }

  async upload(
    path: string,
    bytes: Uint8Array<ArrayBuffer>,
    mime: string,
    name: string,
  ) {
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: mime }), name);
    const resp = await fetch(`${this.url}${path}`, {
      method: 'POST',
      headers: { cookie: this.cookie, 'X-Requested-With': 'agg' },
      body: form,
    });
    if (!resp.ok) {
      throw new Error(`upload ${path}: ${resp.status} ${await resp.text()}`);
    }
    return (await resp.json()) as { id: string };
  }

  async bytes(path: string) {
    const resp = await fetch(`${this.url}${path}`, {
      headers: { cookie: this.cookie },
    });
    if (!resp.ok) {
      throw new Error(`GET ${path}: ${resp.status}`);
    }
    return Buffer.from(await resp.arrayBuffer());
  }

  sse(path: string) {
    const events: { event: string; data: unknown; id?: string }[] = [];
    const controller = new AbortController();
    const result = { events, done: false, stop: () => controller.abort() };
    void (async () => {
      const resp = await fetch(`${this.url}${path}`, {
        headers: { cookie: this.cookie },
        signal: controller.signal,
      });
      const decoder = new TextDecoder();
      let buffer = '';
      // biome-ignore lint/style/noNonNullAssertion: SSE always has a body
      for await (const chunk of resp.body!) {
        buffer += decoder.decode(chunk as Uint8Array, { stream: true });
        let index = buffer.indexOf('\n\n');
        while (index >= 0) {
          const block = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          const fields = Object.fromEntries(
            block
              .split('\n')
              .filter((l) => !l.startsWith(':'))
              .map((l) => [
                l.slice(0, l.indexOf(':')),
                l.slice(l.indexOf(':') + 2),
              ]),
          );
          if (fields.event) {
            events.push({
              event: fields.event,
              data: JSON.parse(fields.data),
              id: fields.id,
            });
          }
          index = buffer.indexOf('\n\n');
        }
      }
    })()
      .catch(() => {})
      .finally(() => {
        result.done = true;
      });
    return result;
  }
}

/** pi in RPC mode with the aggregator plugin + fake provider, in a throwaway agent dir. */
export async function startPi(options: {
  agentDir: string;
  cwd: string;
  extraArgs?: string[];
  env?: Record<string, string>;
}) {
  const pi = join(process.env.HOME ?? '', '.pi/agent/bin/pi');
  const proc = spawn(
    pi,
    [
      '--mode',
      'rpc',
      '-ne',
      '-ns',
      '-e',
      PLUGIN_ENTRY,
      '-e',
      join(REPO, 'packages/plugin/test/e2e/fake-provider.ts'),
      '--model',
      'fake/echo',
      ...(options.extraArgs ?? []),
    ],
    {
      cwd: options.cwd,
      env: {
        ...process.env,
        PI_CODING_AGENT_DIR: options.agentDir,
        PI_OFFLINE: '1',
        ...options.env,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
  return new Rpc(proc);
}

export class Rpc {
  records: Record<string, unknown>[] = [];
  stderr = '';
  private buffer = '';
  private seq = 0;
  readonly proc: ChildProcess;

  constructor(proc: ChildProcess) {
    this.proc = proc;
    proc.stdout?.on('data', (d: Buffer) => {
      this.buffer += d.toString('utf8');
      let index = this.buffer.indexOf('\n');
      while (index >= 0) {
        const line = this.buffer.slice(0, index).replace(/\r$/, '');
        this.buffer = this.buffer.slice(index + 1);
        if (line) {
          this.records.push(JSON.parse(line));
        }
        index = this.buffer.indexOf('\n');
      }
    });
    proc.stderr?.on('data', (d) => {
      this.stderr += d;
    });
  }

  send(command: Record<string, unknown>) {
    const id = `t${this.seq++}`;
    this.proc.stdin?.write(`${JSON.stringify({ id, ...command })}\n`);
    return id;
  }

  async request(command: Record<string, unknown>) {
    const id = this.send(command);
    return await waitFor(`rpc ${command.type}`, async () =>
      this.records.find((r) => r.type === 'response' && r.id === id),
    );
  }

  count(type: string) {
    return this.records.filter((r) => r.type === type).length;
  }

  stop() {
    this.proc.stdin?.end();
    this.proc.kill();
  }
}

export async function makeAgentDir(config: unknown) {
  const root = await mkdtemp(join(tmpdir(), 'agg-e2e-pi-'));
  const agentDir = join(root, 'agent');
  const cwd = join(root, 'work');
  await mkdir(agentDir, { recursive: true });
  await mkdir(cwd, { recursive: true });
  await writeFile(join(agentDir, 'aggregator.json'), JSON.stringify(config));
  return { root, agentDir, cwd };
}

/** Stops the pi a host daemon left running under keepers (it no longer stops them when it exits). */
export async function stopKept(agentDir: string | undefined) {
  if (!agentDir) {
    return;
  }
  const { readdir } = await import('node:fs/promises');
  const { connect } = await import('node:net');
  const dir = join(agentDir, 'pimux', 'run');
  const sockets = (await readdir(dir).catch(() => [] as string[])).filter((n) =>
    n.endsWith('.sock'),
  );
  await Promise.all(
    sockets.map(
      (name) =>
        new Promise<void>((resolve) => {
          const socket = connect(join(dir, name));
          socket.on('error', () => resolve());
          socket.on('close', () => resolve());
          socket.on('connect', () =>
            socket.write(`${JSON.stringify({ type: 'keeper_stop' })}\n`),
          );
          setTimeout(() => {
            socket.destroy();
            resolve();
          }, 8000);
        }),
    ),
  );
}
