import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { connect, type Socket } from 'node:net';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export type RpcRecord = Record<string, unknown> & { type: string };

const keeperEntry = fileURLToPath(
  new URL(
    `./keeper${extname(fileURLToPath(import.meta.url))}`,
    import.meta.url,
  ),
);
const START_TIMEOUT_MS = 30_000;

/**
 * Whether keepers start in a systemd scope of their own: a restart of the daemon's unit kills its whole cgroup, and
 * the keepers must outlive it. Without systemd (or with PI_AGG_SCOPE=0) they start detached, which outlives the
 * daemon's process group but not a unit's cgroup.
 */
function useScope() {
  if (
    process.env.PI_AGG_SCOPE === '0' ||
    process.platform !== 'linux' ||
    !process.env.XDG_RUNTIME_DIR
  ) {
    return false;
  }
  return (
    spawnSync('systemd-run', ['--version'], { stdio: 'ignore' }).status === 0
  );
}

/**
 * A `pi --mode rpc` with id-correlated commands (docs/rpc.md), reached through its keeper (`keeper.ts`), so pi keeps
 * running when the daemon stops: `start` launches one, `attach` takes one back after a restart.
 */
export class RpcProcess {
  readonly exited: Promise<number | null>;
  readonly socketPath: string;
  /** pi's pid, from the keeper's hello. */
  pid: number | undefined;
  private onRecord: (record: RpcRecord) => void;
  private socket: Socket;
  private closed = false;
  private detached = false;
  private stderrTail = '';
  private hello: Promise<void>;
  private pending = new Map<
    string,
    { resolve: (r: RpcRecord) => void; reject: (e: Error) => void }
  >();

  private constructor(
    socket: Socket,
    socketPath: string,
    onRecord: (record: RpcRecord) => void,
  ) {
    this.socket = socket;
    this.socketPath = socketPath;
    this.onRecord = onRecord;
    let greeted: () => void = () => {};
    this.hello = new Promise((resolve) => {
      greeted = resolve;
    });
    let exit: (code: number | null) => void = () => {};
    this.exited = new Promise((resolve) => {
      exit = resolve;
    });
    const finish = (code: number | null) => {
      if (this.closed) {
        return;
      }
      this.closed = true;
      for (const { reject } of this.pending.values()) {
        reject(
          new Error(
            `pi exited (${code}): ${this.stderrTail.trim().slice(-500)}`,
          ),
        );
      }
      this.pending.clear();
      greeted();
      exit(code);
    };
    // Split on LF only: readline would also split on U+2028/2029 inside JSON strings.
    let buffer = '';
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      let index = buffer.indexOf('\n');
      while (index >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, '');
        buffer = buffer.slice(index + 1);
        if (line) {
          this.dispatch(line, greeted, finish);
        }
        index = buffer.indexOf('\n');
      }
    });
    socket.on('error', () => socket.destroy());
    // The keeper is gone without saying pi exited (killed): so is pi.
    socket.on('close', () => {
      if (!this.detached) {
        finish(null);
      }
    });
  }

  /** Starts pi under a new keeper whose socket goes in `runDir`. */
  static async start(
    command: string,
    args: string[],
    options: {
      cwd: string;
      env: NodeJS.ProcessEnv;
      runDir: string;
      onRecord: (record: RpcRecord) => void;
    },
  ): Promise<RpcProcess> {
    await mkdir(options.runDir, { recursive: true, mode: 0o700 });
    const id = randomUUID();
    const socketPath = join(options.runDir, `${id}.sock`);
    const keeper = [keeperEntry, socketPath, command, '--mode', 'rpc', ...args];
    const launch = (scope: boolean) => {
      const child = scope
        ? spawn(
            'systemd-run',
            [
              '--user',
              '--scope',
              '--quiet',
              '--collect',
              `--unit=pimux-pi-${id.slice(0, 8)}`,
              process.execPath,
              ...keeper,
            ],
            {
              cwd: options.cwd,
              env: options.env,
              detached: true,
              stdio: 'ignore',
            },
          )
        : spawn(process.execPath, keeper, {
            cwd: options.cwd,
            env: options.env,
            detached: true,
            stdio: 'ignore',
          });
      child.unref();
      return new Promise<void>((resolve, reject) => {
        child.on('error', reject);
        child.on('exit', (code) =>
          reject(new Error(`pi's keeper exited (${code}) before it listened`)),
        );
        const started = Date.now();
        const poll = setInterval(() => {
          if (existsSync(socketPath)) {
            clearInterval(poll);
            resolve();
          } else if (Date.now() - started > START_TIMEOUT_MS) {
            clearInterval(poll);
            child.kill();
            reject(new Error("pi's keeper did not start"));
          }
        }, 50);
      });
    };
    if (useScope()) {
      try {
        await launch(true);
      } catch {
        // No user systemd after all (no session bus): detached only.
        await launch(false);
      }
    } else {
      await launch(false);
    }
    return RpcProcess.attachListening(
      socketPath,
      options.onRecord,
      Date.now() + START_TIMEOUT_MS,
    );
  }

  /**
   * `attach` to a keeper that has just started: its socket file appears when it binds, a moment before it listens,
   * and connecting in between is refused. Retries that until `until`.
   */
  static async attachListening(
    socketPath: string,
    onRecord: (record: RpcRecord) => void,
    until: number,
  ): Promise<RpcProcess> {
    for (;;) {
      try {
        return await RpcProcess.attach(socketPath, onRecord);
      } catch (error) {
        if (
          (error as NodeJS.ErrnoException).code !== 'ECONNREFUSED' ||
          Date.now() > until
        ) {
          throw error;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
    }
  }

  /** Connects to a running keeper: its hello, then the dialogs pi still waits on, then all pi writes. */
  static attach(
    socketPath: string,
    onRecord: (record: RpcRecord) => void,
  ): Promise<RpcProcess> {
    return new Promise((resolve, reject) => {
      const socket = connect(socketPath);
      const failed = (e: Error) => reject(e);
      socket.once('error', failed);
      socket.once('connect', () => {
        socket.off('error', failed);
        const rpc = new RpcProcess(socket, socketPath, onRecord);
        void rpc.hello.then(() =>
          rpc.closed
            ? reject(
                new Error(`pi exited: ${rpc.stderrTail.trim().slice(-500)}`),
              )
            : resolve(rpc),
        );
      });
    });
  }

  get alive() {
    return !this.closed;
  }

  write(record: Record<string, unknown>) {
    this.socket.write(`${JSON.stringify(record)}\n`);
  }

  /** Resolves with `data` of a successful response; rejects on `success: false` or exit. */
  request<T = unknown>(command: Record<string, unknown>, timeoutMs = 30_000) {
    const id = randomUUID();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`pi did not answer ${command.type}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (r) => {
          clearTimeout(timer);
          r.success
            ? resolve(r.data as T)
            : reject(new Error(String(r.error ?? 'pi error')));
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.write({ ...command, id });
    });
  }

  /** Orderly shutdown (the keeper closes pi's stdin, then SIGTERM if pi doesn't exit). */
  async stop() {
    if (this.closed) {
      return;
    }
    this.write({ type: 'keeper_stop' });
    await this.exited;
  }

  /** Lets go of pi without stopping it: the daemon is going, the next one attaches again. */
  detach() {
    this.detached = true;
    this.socket.end();
  }

  private dispatch(
    line: string,
    greeted: () => void,
    finish: (code: number | null) => void,
  ) {
    let record: RpcRecord;
    try {
      record = JSON.parse(line);
    } catch {
      return;
    }
    if (record.type === 'keeper') {
      this.pid = typeof record.pid === 'number' ? record.pid : undefined;
      greeted();
      return;
    }
    if (record.type === 'keeper_exit') {
      this.stderrTail = String(record.stderr ?? '');
      finish(typeof record.code === 'number' ? record.code : null);
      return;
    }
    if (record.type === 'response' && typeof record.id === 'string') {
      const waiter = this.pending.get(record.id);
      if (waiter) {
        this.pending.delete(record.id);
        waiter.resolve(record);
        return;
      }
    }
    this.onRecord(record);
  }
}
