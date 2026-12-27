#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import {
  mkdir,
  readdir,
  readFile,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { extname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MAYBE_OPEN,
  type ResumableSession,
  type ServerMessage,
  type SpawnResult,
  type UiRequest,
  type UiResponse,
} from '@pi-aggregator/protocol';
import { completeCommands, completeFiles } from './complete.ts';
import { agentDir, loadConfig } from './config.ts';
import { Connection } from './connection.ts';
import { listDirs } from './dirs.ts';
import { clipStatuses } from './footer.ts';
import { git } from './git.ts';
import {
  checkSource,
  listPackages,
  packageUpdates,
  piVersionOf,
  runPi,
  setPackageEnabled,
} from './packages.ts';
import { RpcProcess, type RpcRecord } from './rpc.ts';
import {
  findPi,
  moveSession,
  piProcessesIn,
  readSession,
  type Scan,
  scanSession,
} from './sessions.ts';
import { builtinWidgets, globalWidgets, WidgetSync } from './widgets.ts';

const USAGE = `usage: pi-agg host [-- <extra pi args>]

Keeps a connection to pimux so the web can start, resume and stop
headless pi sessions on this machine. Pair first with /pimux login inside pi.
Env: PI_AGG_PI_BIN (default: the first pi on PATH outside node_modules),
PI_AGG_SYNC=0 (don't copy sessions on disk to the server), PI_AGG_SYNC_EVERY (seconds, default 300).`;

const DIALOGS = new Set(['select', 'confirm', 'input', 'editor']);

const SYNC = process.env.PI_AGG_SYNC !== '0';
const SYNC_EVERY_MS = (Number(process.env.PI_AGG_SYNC_EVERY) || 300) * 1000;
// After a server restart, terminal pi reconnect too (backoff up to 30s); wait for them, so their
// running sessions count as live rather than as only on disk.
const SYNC_FIRST_MS = Math.min(60_000, SYNC_EVERY_MS);

interface Managed {
  /** Set once its keeper answered; records may arrive before (a reattach replays open dialogs). */
  rpc: RpcProcess;
  sessionId: string;
  sessionFile?: string;
  dialogs: Map<string, UiRequest>;
  /** The footer statuses its pi set (RPC `setStatus`), sent to the server. */
  statuses: Map<string, string>;
  statusTimer?: NodeJS.Timeout;
}

/** Where the keepers of the daemon's pi put their sockets (`keeper.ts`). */
const runDir = () => join(agentDir(), 'pimux', 'run');

/**
 * The daemon's id, the same across restarts: the pi it started carry it (PI_AGG_DAEMON, the server's `managedBy`), so
 * the next daemon process is theirs too.
 */
async function daemonId() {
  const file = join(agentDir(), 'pimux', 'daemon-id');
  const saved = (await readFile(file, 'utf8').catch(() => '')).trim();
  if (saved) {
    return saved;
  }
  const id = randomUUID();
  await mkdir(join(agentDir(), 'pimux'), { recursive: true, mode: 0o700 });
  await writeFile(file, `${id}\n`);
  return id;
}

const pluginEntry = fileURLToPath(
  new URL(`./index${extname(fileURLToPath(import.meta.url))}`, import.meta.url),
);

class HostDaemon {
  private managed = new Set<Managed>();
  /** Session file scans, reused while the file's mtime and size are unchanged. */
  private scans = new Map<
    string,
    { mtime: number; size: number; scan: Scan | null }
  >();
  private connection: Connection;
  private syncTimers: NodeJS.Timeout[] = [];
  // Global widgets are uploaded even with no pi open on the machine.
  private widgets: WidgetSync;
  private readonly piBin: string;
  private readonly piArgs: string[];

  constructor(
    connection: (daemon: HostDaemon) => Connection,
    piArgs: string[],
  ) {
    this.piBin = process.env.PI_AGG_PI_BIN ?? findPi(process.env.PATH ?? '');
    console.log(`[pi-agg] starts ${this.piBin}`);
    console.log(
      SYNC
        ? `[pi-agg] copies sessions on disk to the server every ${SYNC_EVERY_MS / 1000}s`
        : '[pi-agg] disk sync off (PI_AGG_SYNC=0)',
    );
    this.piArgs = piArgs;
    this.connection = connection(this);
    this.widgets = new WidgetSync(
      [globalWidgets(agentDir()), builtinWidgets()],
      (method, params) => this.connection.call(method, params),
    );
  }

  async start() {
    await this.reattach();
    this.connection.start();
    this.widgets.start();
    if (SYNC) {
      this.syncTimers.push(
        setInterval(
          () => this.connection.send({ type: 'sync' }),
          SYNC_EVERY_MS,
        ),
      );
    }
  }

  async shutdown() {
    for (const timer of this.syncTimers) {
      clearTimeout(timer);
    }
    this.widgets.stop();
    this.connection.stop();
    // The sessions keep running (their keepers hold them); the next daemon attaches again.
    for (const m of this.managed) {
      m.rpc.detach();
    }
  }

  /** Takes back the pi a previous daemon process started (still running under their keepers). */
  private async reattach() {
    const dir = runDir();
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      if (!name.endsWith('.sock')) {
        continue;
      }
      const socket = join(dir, name);
      const m = {
        sessionId: '',
        dialogs: new Map(),
        statuses: new Map(),
      } as Managed;
      try {
        m.rpc = await RpcProcess.attach(socket, (record) =>
          this.onRecord(m, record),
        );
        this.adopt(m);
        await this.refresh(m);
        this.managed.add(m);
        console.log(`[pi-agg] took back session ${m.sessionId}`);
      } catch {
        // Its keeper is gone (the machine restarted, it was killed): a stale socket.
        m.rpc?.detach();
        await unlink(socket).catch(() => {});
      }
    }
  }

  /** What happens when a managed pi exits: the server hears its dialogs closed. */
  private adopt(m: Managed) {
    void m.rpc.exited.then(() => {
      this.managed.delete(m);
      for (const requestId of m.dialogs.keys()) {
        this.connection.send({
          type: 'ui_closed',
          sessionId: m.sessionId,
          requestId,
        });
      }
    });
  }

  /** After a reconnect the server has forgotten open dialogs. */
  onWelcome() {
    this.widgets.onConnected();
    if (SYNC) {
      this.syncTimers.push(
        setTimeout(() => this.connection.send({ type: 'sync' }), SYNC_FIRST_MS),
      );
    }
    for (const m of this.managed) {
      // A server restarted forgets them.
      if (m.statuses.size > 0) {
        this.reportStatuses(m);
      }
      for (const request of m.dialogs.values()) {
        this.connection.send({
          type: 'ui_request',
          sessionId: m.sessionId,
          request,
        });
      }
    }
  }

  async onMessage(message: ServerMessage) {
    if (!('reqId' in message)) {
      return;
    }
    try {
      const data = await this.handle(message);
      this.connection.send({
        type: 'result',
        reqId: message.reqId,
        ok: true,
        data,
      });
    } catch (e) {
      this.connection.send({
        type: 'result',
        reqId: message.reqId,
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  private async handle(message: ServerMessage): Promise<unknown> {
    switch (message.type) {
      case 'listResumable':
        return await this.listResumable();
      // For a session whose pi isn't running: in the folder the server names (it started pi there itself).
      case 'git':
        if (!message.cwd || !isAbsolute(message.cwd)) {
          throw new Error('cwd is an absolute folder');
        }
        return await git(message.cwd, message.op, message.args);
      // Files in the folder the server names; commands from a session this daemon runs, asked of pi itself (its RPC
      // lists them, whatever plugin version runs inside it).
      case 'complete': {
        if (message.kind === 'command') {
          if (!message.sessionId) {
            return [];
          }
          const listed = await this.find(message.sessionId).rpc.request<{
            commands: { name: string; description?: string; source: string }[];
          }>({ type: 'get_commands' });
          return completeCommands(listed.commands ?? [], message.query);
        }
        if (!message.cwd || !isAbsolute(message.cwd)) {
          throw new Error('cwd is an absolute folder');
        }
        return await completeFiles(message.cwd, message.query);
      }
      case 'packages':
        return await this.packages(message.op, message.source);
      case 'listDirs':
        return { dirs: await listDirs(message.path) };
      case 'moveSession':
        return await this.moveSession(
          message.cwd,
          message.file,
          message.sessionId,
        );
      case 'readSession':
        return await readSession(this.sessionFile(message.file), message.start);
      case 'spawn':
        return await this.spawn(
          message.cwd,
          message.sessionFile,
          message.force,
        );
      case 'clearQueue':
        return await this.find(message.sessionId).rpc.request({
          type: 'clear_queue',
        });
      case 'stop': {
        const m = this.find(message.sessionId);
        this.managed.delete(m);
        await m.rpc.stop();
        return null;
      }
      case 'fork': {
        const m = this.find(message.sessionId);
        const result = await m.rpc.request<{
          text?: string;
          cancelled: boolean;
        }>({
          type: 'fork',
          entryId: message.entryId,
        });
        if (result.cancelled) {
          throw new Error('an extension cancelled the fork');
        }
        await this.refresh(m);
        return {
          sessionId: m.sessionId,
          text: result.text,
        } satisfies SpawnResult;
      }
      case 'ui_response': {
        const m = this.find(message.sessionId);
        if (!m.dialogs.delete(message.requestId)) {
          throw new Error('dialog already closed');
        }
        m.rpc.write({
          type: 'extension_ui_response',
          id: message.requestId,
          ...toRpc(message.response),
        });
        this.connection.send({
          type: 'ui_closed',
          sessionId: m.sessionId,
          requestId: message.requestId,
        });
        return null;
      }
      default:
        throw new Error(
          `this pi-agg host predates "${message.type}"; restart it to load the update`,
        );
    }
  }

  private find(sessionId: string) {
    for (const m of this.managed) {
      if (m.sessionId === sessionId) {
        return m;
      }
    }
    throw new Error('session is not managed by this daemon');
  }

  /** The machine's pi packages, for its owner on the machines page. Running pi pick changes up on /reload. */
  private async packages(op: string, source?: string) {
    switch (op) {
      case 'list':
        return {
          pi: { version: await piVersionOf(this.piBin) },
          packages: await listPackages(agentDir()),
        };
      case 'updates':
        return { updates: await packageUpdates(agentDir()) };
      case 'install':
        return await runPi(this.piBin, ['install', checkSource(source)]);
      case 'remove':
        return await runPi(this.piBin, ['remove', checkSource(source)]);
      case 'update':
        return await runPi(
          this.piBin,
          source ? ['update', checkSource(source)] : ['update', '--extensions'],
        );
      case 'updatePi': {
        // Sessions already running keep their pi; new ones start the updated one.
        const result = await runPi(this.piBin, ['update', 'self']);
        return { ...result, version: await piVersionOf(this.piBin) };
      }
      case 'enable':
      case 'disable':
        await setPackageEnabled(
          agentDir(),
          checkSource(source),
          op === 'enable',
        );
        return { output: `${source} ${op}d` };
      default:
        throw new Error(`unknown packages op ${op}`);
    }
  }

  /** A folder on this machine as the web names it (`~` for home), which must exist. */
  private async directory(cwdInput: string) {
    const cwd = resolve(
      cwdInput === '~'
        ? homedir()
        : cwdInput.startsWith('~/')
          ? join(homedir(), cwdInput.slice(2))
          : cwdInput,
    );
    if (!(await stat(cwd).catch(() => null))?.isDirectory()) {
      throw new Error(`${cwdInput} is not a directory on ${hostname()}`);
    }
    return cwd;
  }

  /**
   * A session to another folder (its own one is gone): pi's header and folder for it, as pi would have. A pi this daemon
   * runs on it is stopped for it (only while idle) and started again in the new folder.
   */
  private async moveSession(
    cwdInput: string,
    file?: string,
    sessionId?: string,
  ) {
    const cwd = await this.directory(cwdInput);
    const running = sessionId ? this.find(sessionId) : undefined;
    const path = running?.sessionFile ?? this.sessionFile(file ?? '');
    const m = running ?? [...this.managed].find((m) => m.sessionFile === path);
    if (m) {
      const state = await m.rpc.request<{
        isStreaming?: boolean;
        isCompacting?: boolean;
      }>({ type: 'get_state' });
      if (state.isStreaming || state.isCompacting) {
        throw new Error(
          'pi is working on this session: move it once it is done',
        );
      }
      this.managed.delete(m);
      await m.rpc.stop();
    }
    const moved = await moveSession(agentDir(), path, cwd);
    if (m) {
      // The move is done either way: a pi that fails to start starts again on the next prompt.
      await this.spawn(cwd, moved.file, true).catch((e: Error) =>
        console.warn(`[pi-agg] starting ${moved.file} again: ${e.message}`),
      );
    }
    return moved;
  }

  private async spawn(
    cwdInput: string,
    sessionFile?: string,
    force = false,
  ): Promise<SpawnResult> {
    const cwd = await this.directory(cwdInput).catch((e: Error) => {
      throw sessionFile
        ? new Error(
            `${e.message}: this session's folder is gone (moved or deleted). Move the session to another folder in its info tab.`,
          )
        : e;
    });
    if (sessionFile) {
      if (!isAbsolute(sessionFile) || !sessionFile.endsWith('.jsonl')) {
        throw new Error('sessionFile must be an absolute .jsonl path');
      }
      for (const m of this.managed) {
        if (m.sessionFile === sessionFile) {
          return { sessionId: m.sessionId };
        }
      }
      if (!force) {
        const own = new Set([...this.managed].map((m) => m.rpc.pid));
        const others = await piProcessesIn(cwd, own);
        if (others.length > 0) {
          throw new Error(
            `pi (pid ${others.join(', ')}) is running in ${cwd} and ${MAYBE_OPEN}; two pi processes on one session file diverge and can corrupt it. Close it there (or /reload it so the plugin mirrors it), or resume anyway.`,
          );
        }
      }
    }

    const m = {
      sessionId: '',
      dialogs: new Map(),
      statuses: new Map(),
    } as Managed;
    m.rpc = await RpcProcess.start(
      this.piBin,
      [
        '-e',
        pluginEntry,
        ...(sessionFile ? ['--session', sessionFile] : []),
        ...this.piArgs,
      ],
      {
        cwd,
        env: {
          ...process.env,
          PI_AGG_DAEMON: this.connection.processId,
          PI_AGG_PLUGIN: pluginEntry,
        },
        runDir: runDir(),
        onRecord: (record) => this.onRecord(m, record),
      },
    );
    this.adopt(m);

    try {
      await this.refresh(m);
    } catch (e) {
      await m.rpc.stop();
      throw e;
    }
    this.managed.add(m);
    for (const request of m.dialogs.values()) {
      this.connection.send({
        type: 'ui_request',
        sessionId: m.sessionId,
        request,
      });
    }
    return { sessionId: m.sessionId };
  }

  /** The session id changes on fork; re-read it from pi. */
  private async refresh(m: Managed) {
    const state = await m.rpc.request<{
      sessionId: string;
      sessionFile?: string;
    }>({ type: 'get_state' }, 60_000);
    m.sessionId = state.sessionId;
    m.sessionFile = state.sessionFile;
  }

  /** pi in RPC mode sends each footer status here: reported for the session, a burst sent once. */
  private onStatus(m: Managed, record: RpcRecord) {
    if (typeof record.statusKey !== 'string') {
      return;
    }
    if (typeof record.statusText === 'string') {
      m.statuses.set(record.statusKey, record.statusText);
    } else {
      m.statuses.delete(record.statusKey);
    }
    this.reportStatuses(m);
  }

  // A burst (a reattach replays them all) is sent once; before pi's session id is known, a little later.
  private reportStatuses(m: Managed) {
    m.statusTimer ??= setTimeout(() => {
      m.statusTimer = undefined;
      if (!m.sessionId) {
        if (this.managed.has(m) || m.rpc?.alive) {
          this.reportStatuses(m);
        }
        return;
      }
      this.connection.send({
        type: 'statuses',
        sessionId: m.sessionId,
        statuses: clipStatuses(m.statuses) ?? {},
      });
    }, 300);
  }

  private onRecord(m: Managed, record: RpcRecord) {
    if (
      record.type === 'extension_ui_request' &&
      record.method === 'setStatus'
    ) {
      this.onStatus(m, record);
      return;
    }
    if (
      record.type !== 'extension_ui_request' ||
      !DIALOGS.has(String(record.method))
    ) {
      return;
    }
    const request: UiRequest = {
      id: String(record.id),
      method: record.method as UiRequest['method'],
      title: record.title as string | undefined,
      message: record.message as string | undefined,
      options: record.options as string[] | undefined,
      placeholder: record.placeholder as string | undefined,
      prefill: record.prefill as string | undefined,
    };
    m.dialogs.set(request.id, request);
    if (typeof record.timeout === 'number') {
      // pi resolves timed-out dialogs itself without telling the client.
      setTimeout(() => {
        if (m.dialogs.delete(request.id)) {
          this.connection.send({
            type: 'ui_closed',
            sessionId: m.sessionId,
            requestId: request.id,
          });
        }
      }, record.timeout);
    }
    if (m.sessionId) {
      this.connection.send({
        type: 'ui_request',
        sessionId: m.sessionId,
        request,
      });
    }
  }

  private async listResumable(): Promise<ResumableSession[]> {
    const running = new Set([...this.managed].map((m) => m.sessionFile));
    const root = join(agentDir(), 'sessions');
    const files: { file: string; mtime: number; size: number }[] = [];
    for (const dir of await readdir(root).catch(() => [])) {
      for (const name of await readdir(join(root, dir)).catch(() => [])) {
        const file = join(root, dir, name);
        if (name.endsWith('.jsonl') && !running.has(file)) {
          const info = await stat(file).catch(() => null);
          if (info?.isFile()) {
            files.push({ file, mtime: info.mtimeMs, size: info.size });
          }
        }
      }
    }
    files.sort((a, b) => b.mtime - a.mtime);

    const result: ResumableSession[] = [];
    for (const { file, mtime, size } of files) {
      let cached = this.scans.get(file);
      if (cached?.mtime !== mtime || cached.size !== size) {
        cached = {
          mtime,
          size,
          scan: await scanSession(file).catch(() => null),
        };
        this.scans.set(file, cached);
      }
      if (cached.scan) {
        result.push({
          file,
          ...cached.scan,
          modifiedAt: new Date(mtime).toISOString(),
        });
      }
    }
    return result;
  }

  /** Only pi's own top-level session files; the web must not pick arbitrary files to read. */
  private sessionFile(file: string) {
    const root = join(agentDir(), 'sessions');
    const path = resolve(file);
    if (!path.startsWith(`${root}/`) || !path.endsWith('.jsonl')) {
      throw new Error('not a pi session file');
    }
    return path;
  }
}

function toRpc(response: UiResponse) {
  if ('cancelled' in response) {
    return { cancelled: true };
  }
  return 'confirmed' in response
    ? { confirmed: response.confirmed }
    : { value: response.value };
}

async function main(argv: string[]) {
  const [command, ...rest] = argv;
  if (command !== 'host') {
    console.log(USAGE);
    process.exit(command === undefined || command === '--help' ? 0 : 1);
  }
  const piArgs = rest[0] === '--' ? rest.slice(1) : rest;
  const config = await loadConfig();
  if (!config) {
    console.error(
      'Not paired: run /pimux login <url> inside pi on this machine first.',
    );
    process.exit(1);
  }

  const processId = await daemonId();
  const piVersion =
    (await piVersionOf(
      process.env.PI_AGG_PI_BIN ?? findPi(process.env.PATH ?? ''),
    )) ?? 'daemon';
  const daemon = new HostDaemon(
    (d) =>
      new Connection({
        config,
        piVersion,
        daemon: true,
        processId,
        onWelcome: () => d.onWelcome(),
        onMessage: (m) => void d.onMessage(m),
        onStatus: (status) => {
          console.log(`[pi-agg] ${config.url}: ${status}`);
          if (status === 'unauthorized') {
            console.error(
              '[pi-agg] host token rejected (revoked?). Waiting for /pimux login in a pi on this machine.',
            );
          }
        },
      }),
    piArgs,
  );
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(
      signal,
      () => void daemon.shutdown().then(() => process.exit(0)),
    );
  }
  await daemon.start();
}

await main(process.argv.slice(2));
