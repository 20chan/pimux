import { execFile } from 'node:child_process';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';

const STATUSES_MAX = 20;
const TEXT_MAX = 300;
const BRANCH_EVERY_MS = 10_000;
const NOTIFY_MAX = 2000;
// @pi-plugins/fast-mode keeps its footer segments in this registry; its "fast-mode" one is set while fast mode applies.
const STATUSLINE = Symbol.for('@pi-plugins/statusline-registry');
const NOTIFY = Symbol.for('pimux.notify');

export type NotifyLevel = 'info' | 'warning' | 'error';
type Sink = (message: string, level: NotifyLevel) => void;
type HookedUi = ExtensionContext['ui'] & { [NOTIFY]?: { sink: Sink | null } };

/** At most STATUSES_MAX statuses, each clipped: they ride along every state update. */
export function clipStatuses(
  map: ReadonlyMap<string, string>,
): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  let n = 0;
  for (const [key, text] of map) {
    if (n++ >= STATUSES_MAX) {
      break;
    }
    out[key.slice(0, 60)] = text.slice(0, TEXT_MAX);
  }
  return n > 0 ? out : undefined;
}

/**
 * What pi's footer shows besides what pimux mirrors already: other extensions' statuses and the git branch.
 * pi hands the statuses only to a custom footer: in a terminal, one is set just long enough to keep pi's live list,
 * then pi's own footer is restored (its factory runs at once, in pi 1.4 and 1.11). In RPC mode there is no footer;
 * the host daemon sees each status pi sends and reports them itself.
 */
export class FooterInfo {
  private statusMap: ReadonlyMap<string, string> | null = null;
  branch: string | undefined;
  private timer: NodeJS.Timeout | null = null;
  private readonly cwd: string;

  private unhook: () => void = () => {};
  /** Asked-for notices (`nextNotify`): each takes the first one it matches. */
  private waiting = new Set<{
    match: (message: string) => boolean;
    take: (message: string) => void;
  }>();

  /** onNotify: every `ctx.ui.notify` in this pi, any extension's (they share one ui object). */
  constructor(ctx: ExtensionContext, onNotify?: Sink) {
    this.cwd = ctx.cwd;
    if (onNotify) {
      this.hookNotify(ctx, (message, level) => {
        // A notice something here asked for (`nextNotify`) is its answer, not news for the transcript.
        const waiter = [...this.waiting].find((w) => w.match(message));
        if (waiter) {
          this.waiting.delete(waiter);
          waiter.take(message);
        } else {
          onNotify(message, level);
        }
      });
    }
    // shortcut: restoring the built-in footer drops another extension's custom footer, if one set it before us.
    try {
      ctx.ui.setFooter((_tui, _theme, data) => {
        this.statusMap = data.getExtensionStatuses();
        return { render: () => [], invalidate: () => {} };
      });
      ctx.ui.setFooter(undefined);
    } catch {
      // no footer here (RPC, print mode): statuses come from the daemon, or not at all
    }
    void this.readBranch();
    this.timer = setInterval(() => void this.readBranch(), BRANCH_EVERY_MS);
    this.timer.unref();
  }

  get statuses() {
    return this.statusMap ? clipStatuses(this.statusMap) : undefined;
  }

  /**
   * Runs `run` and answers the first notice within `ms` that `match` accepts, e.g. a command's output (taken from the
   * transcript); other extensions' notices go on as usual. null when none came.
   */
  nextNotify(
    run: () => void,
    ms: number,
    match: (message: string) => boolean,
  ): Promise<string | null> {
    return new Promise((resolve) => {
      const waiter = {
        match,
        take: (message: string) => {
          clearTimeout(timer);
          resolve(message);
        },
      };
      const timer = setTimeout(() => {
        this.waiting.delete(waiter);
        resolve(null);
      }, ms);
      this.waiting.add(waiter);
      run();
    });
  }

  get fast() {
    const segments = (globalThis as Record<symbol, unknown>)[STATUSLINE];
    return segments instanceof Map && segments.has('fast-mode')
      ? true
      : undefined;
  }

  // Wrapped once per ui object (a new session or /reload may bring a new one); each runtime only swaps the sink.
  private hookNotify(ctx: ExtensionContext, sink: Sink) {
    try {
      const ui = ctx.ui as HookedUi;
      let hook = ui[NOTIFY];
      if (!hook) {
        const created: { sink: Sink | null } = { sink: null };
        const original = ui.notify.bind(ui);
        ui.notify = (message, type) => {
          try {
            created.sink?.(
              String(message).slice(0, NOTIFY_MAX),
              type ?? 'info',
            );
          } catch {
            // the web copy must never break pi's own notice
          }
          return original(message, type);
        };
        ui[NOTIFY] = created;
        hook = created;
      }
      hook.sink = sink;
      this.unhook = () => {
        if (hook.sink === sink) {
          hook.sink = null;
        }
      };
    } catch {
      // a ui without notify (print mode): nothing to copy
    }
  }

  stop() {
    this.unhook();
    if (this.timer) {
      clearInterval(this.timer);
    }
  }

  private readBranch() {
    return new Promise<void>((resolve) =>
      execFile(
        'git',
        ['-C', this.cwd, 'rev-parse', '--abbrev-ref', 'HEAD'],
        { timeout: 5000 },
        (error, stdout) => {
          const name = error ? '' : stdout.trim();
          if (name === 'HEAD') {
            execFile(
              'git',
              ['-C', this.cwd, 'rev-parse', '--short', 'HEAD'],
              { timeout: 5000 },
              (e, out) => {
                this.branch = e ? undefined : out.trim() || undefined;
                resolve();
              },
            );
            return;
          }
          this.branch = name || undefined;
          resolve();
        },
      ),
    );
  }
}
