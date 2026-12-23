#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { unlinkSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';

/**
 * Keeps one `pi --mode rpc` of the host daemon running when the daemon stops or restarts: it holds pi's stdio (pi
 * exits when its stdin closes) and serves it on a unix socket the daemon connects to, the newest client only.
 *
 *   keeper <socket> <command> [args...]     (cwd and environment are pi's)
 *
 * To a client: a hello line `{"type":"keeper","pid"}`, then the dialogs pi still waits on (the daemon that saw them may
 * be gone), then every line pi writes. When pi exits: `{"type":"keeper_exit","code","stderr"}`, and the keeper ends.
 * From a client: lines for pi, and `{"type":"keeper_stop"}`: close pi's stdin, SIGTERM after 5 s.
 * Started detached (and in a systemd scope of its own where there is one), so the daemon's end is not pi's.
 */
const DIALOGS = new Set(['select', 'confirm', 'input', 'editor']);
const STOP_GRACE_MS = 5000;

const [socketPath, command, ...args] = process.argv.slice(2);
if (!socketPath || !command) {
  console.error('usage: keeper <socket> <command> [args...]');
  process.exit(2);
}

const pi = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
let client: Socket | null = null;
/** Dialog id → its line, until pi gets an answer or the dialog times out. */
const dialogs = new Map<string, string>();
/** Status key → its last setStatus line, replayed like dialogs (a new daemon shows them without waiting). */
const statuses = new Map<string, string>();
let stderrTail = '';
let stopping = false;
let everConnected = false;
/** Set once pi exited: what the next client hears before the keeper ends. */
let exitLine: string | null = null;
/** How long an exit waits for the daemon's first connection: pi that fails at start still reports why. */
const FIRST_CLIENT_MS = 10_000;

const send = (line: string) => {
  client?.write(`${line}\n`);
};

/** Calls `onLine` for each complete line; LF only (U+2028 may sit inside a JSON string). */
function lines(onLine: (line: string) => void) {
  let rest = '';
  return (chunk: Buffer) => {
    rest += chunk.toString('utf8');
    let index = rest.indexOf('\n');
    while (index >= 0) {
      const line = rest.slice(0, index).replace(/\r$/, '');
      rest = rest.slice(index + 1);
      if (line) {
        onLine(line);
      }
      index = rest.indexOf('\n');
    }
  };
}

function parse(line: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(line);
    return typeof value === 'object' && value !== null ? value : null;
  } catch {
    return null;
  }
}

pi.stdout.on(
  'data',
  lines((line) => {
    // Only dialog lines are parsed: most lines are streaming deltas.
    if (line.includes('"extension_ui_request"')) {
      const record = parse(line);
      if (
        record?.type === 'extension_ui_request' &&
        DIALOGS.has(String(record.method)) &&
        typeof record.id === 'string'
      ) {
        const id = record.id;
        dialogs.set(id, line);
        if (typeof record.timeout === 'number') {
          setTimeout(() => dialogs.delete(id), record.timeout).unref();
        }
      } else if (
        record?.type === 'extension_ui_request' &&
        record.method === 'setStatus' &&
        typeof record.statusKey === 'string'
      ) {
        if (typeof record.statusText === 'string') {
          statuses.set(record.statusKey, line);
        } else {
          statuses.delete(record.statusKey);
        }
      }
    }
    send(line);
  }),
);
pi.stderr.on('data', (chunk: Buffer) => {
  stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4000);
});

function stop() {
  if (stopping) {
    return;
  }
  stopping = true;
  pi.stdin.end();
  setTimeout(() => pi.kill('SIGTERM'), STOP_GRACE_MS).unref();
}

const server = createServer((socket) => {
  client?.destroy();
  client = socket;
  socket.on('error', () => socket.destroy());
  socket.on('close', () => {
    if (client === socket) {
      client = null;
    }
  });
  socket.on(
    'data',
    lines((line) => {
      const record = parse(line);
      if (record?.type === 'keeper_stop') {
        stop();
        return;
      }
      if (
        record?.type === 'extension_ui_response' &&
        typeof record.id === 'string'
      ) {
        dialogs.delete(record.id);
      }
      if (!stopping) {
        pi.stdin.write(`${line}\n`);
      }
    }),
  );
  everConnected = true;
  send(JSON.stringify({ type: 'keeper', pid: pi.pid }));
  for (const line of [...statuses.values(), ...dialogs.values()]) {
    send(line);
  }
  if (exitLine) {
    finish();
  }
});

function end(code: number | null) {
  exitLine = JSON.stringify({ type: 'keeper_exit', code, stderr: stderrTail });
  if (client || everConnected) {
    finish();
  } else {
    setTimeout(finish, FIRST_CLIENT_MS).unref();
  }
}

let finished = false;
function finish() {
  if (finished) {
    return;
  }
  finished = true;
  if (exitLine) {
    send(exitLine);
  }
  client?.end();
  server.close();
  try {
    unlinkSync(socketPath);
  } catch {
    // already gone
  }
  // Let the last line reach the client.
  setTimeout(() => process.exit(0), 200);
}

pi.on('exit', (code) => end(code));
pi.on('error', (e) => {
  stderrTail += String(e);
  end(null);
});
pi.stdin.on('error', () => {
  // pi is gone; its exit ends the keeper
});
// Stopping the keeper (its scope, a kill) stops pi in order.
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
process.on('SIGHUP', () => {});

server.listen(socketPath);
