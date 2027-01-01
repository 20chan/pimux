import { randomUUID } from 'node:crypto';
import {
  CLOSE_REVOKED,
  CLOSE_UNAUTHORIZED,
  type HostMessage,
  PROTOCOL_VERSION,
  type ServerMessage,
} from '@pi-aggregator/protocol';
import { type Config, loadConfig } from './config.ts';

const CONFIG_POLL_MS = 5000;
const CALL_TIMEOUT_MS = 30_000;

export type ConnectionStatus =
  'connecting' | 'connected' | 'offline' | 'unauthorized';

export interface ConnectionOptions {
  config: Config;
  piVersion: string;
  daemon?: boolean;
  /** Default: a new one. The daemon keeps one across restarts (its pi name it as their `managedBy`). */
  processId?: string;
  managedBy?: string;
  onWelcome: () => void;
  onMessage: (message: ServerMessage) => void;
  onStatus?: (status: ConnectionStatus) => void;
}

/**
 * One outbound WebSocket to the aggregator with reconnect + backoff.
 * No outbox: after every reconnect the owner re-announces its sessions and the server's
 * `known` reply tells it which entries to resend, so nothing persistent is lost.
 */
/** The call didn't get an answer (not connected, timed out, connection lost): unlike a refusal, it may be retried. */
export class TransportError extends Error {}

export class Connection {
  readonly processId: string;
  private ws: WebSocket | null = null;
  private retry = 0;
  /** The server takes questions (ask_user); as it last said, through a reconnect. */
  asks = false;
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  status: ConnectionStatus = 'connecting';
  private readonly options: ConnectionOptions;
  private calls = new Map<
    string,
    { resolve: (data: unknown) => void; reject: (error: Error) => void }
  >();
  private callSeq = 0;

  constructor(options: ConnectionOptions) {
    this.options = options;
    this.processId = options.processId ?? randomUUID();
  }

  start() {
    this.stopped = false;
    this.connect();
  }

  stop() {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.ws?.close(1000, 'bye');
    this.ws = null;
    this.failCalls('stopped');
  }

  get open() {
    return (
      this.ws?.readyState === WebSocket.OPEN && this.status === 'connected'
    );
  }

  /** A request to the server (`call`); rejects when not connected, on its error, or after `timeoutMs`. */
  call(
    method: string,
    params: unknown,
    timeoutMs = CALL_TIMEOUT_MS,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (!this.open) {
      return Promise.reject(new TransportError('not connected to pimux'));
    }
    const reqId = `c${++this.callSeq}`;
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };
      const timer = setTimeout(() => {
        this.calls.delete(reqId);
        done();
        reject(new TransportError('pimux did not answer'));
      }, timeoutMs);
      // Stops waiting here; the server still finishes the call (its late reply is dropped).
      const onAbort = () => {
        this.calls.delete(reqId);
        done();
        reject(signal?.reason ?? new Error('aborted'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.calls.set(reqId, {
        resolve: (data) => {
          done();
          resolve(data);
        },
        reject: (error) => {
          done();
          reject(error);
        },
      });
      this.send({ type: 'call', reqId, method, params });
    });
  }

  private failCalls(reason: string) {
    for (const { reject } of this.calls.values()) {
      reject(new TransportError(reason));
    }
    this.calls.clear();
  }

  send(message: HostMessage) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message));
    }
  }

  private setStatus(status: ConnectionStatus) {
    this.status = status;
    this.options.onStatus?.(status);
  }

  /**
   * `/pimux login` in any pi here saves the config file every pi on the machine reads: a new token
   * (paired again) or a new server address. Picked up before each reconnect.
   */
  private async adoptSavedConfig() {
    const saved = await loadConfig();
    const changed =
      saved !== null &&
      (saved.url !== this.options.config.url ||
        saved.token !== this.options.config.token);
    if (changed) {
      this.options.config = saved;
    }
    return changed;
  }

  /** Token revoked: wait until the machine is paired again. */
  private waitForNewToken() {
    this.timer = setTimeout(async () => {
      const changed = await this.adoptSavedConfig();
      if (this.stopped) {
        return;
      }
      if (changed) {
        this.connect();
      } else {
        this.waitForNewToken();
      }
    }, CONFIG_POLL_MS);
  }

  private connect() {
    const url = new URL('/ws/host', this.options.config.url);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    this.setStatus('connecting');

    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => {
      this.send({
        type: 'hello',
        token: this.options.config.token,
        protocol: PROTOCOL_VERSION,
        processId: this.processId,
        hostName: this.options.config.hostName,
        piVersion: this.options.piVersion,
        daemon: this.options.daemon,
        managedBy: this.options.managedBy,
      });
    };
    ws.onmessage = (e) => {
      let message: ServerMessage;
      try {
        message = JSON.parse(String(e.data)) as ServerMessage;
      } catch {
        return;
      }
      if (message.type === 'reply') {
        const call = this.calls.get(message.reqId);
        this.calls.delete(message.reqId);
        if (message.ok) {
          call?.resolve(message.data);
        } else {
          call?.reject(new Error(message.error ?? 'pimux error'));
        }
        return;
      }
      if (message.type === 'welcome') {
        this.retry = 0;
        this.asks = Boolean(message.asks);
        this.setStatus('connected');
        this.options.onWelcome();
        return;
      }
      this.options.onMessage(message);
    };
    ws.onclose = (e) => {
      if (this.ws !== ws) {
        return;
      }
      this.failCalls('the connection to pimux closed');
      this.ws = null;
      if (e.code === CLOSE_UNAUTHORIZED || e.code === CLOSE_REVOKED) {
        this.setStatus('unauthorized');
        this.waitForNewToken();
        return;
      }
      this.setStatus('offline');
      if (!this.stopped) {
        const delay = Math.min(30_000, 1000 * 2 ** this.retry++);
        this.timer = setTimeout(
          async () => {
            await this.adoptSavedConfig();
            if (!this.stopped) {
              this.connect();
            }
          },
          delay * (0.5 + Math.random() / 2),
        );
      }
    };
    ws.onerror = () => {
      // onclose follows and schedules the retry
    };
  }
}
