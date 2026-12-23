import { execFile } from 'node:child_process';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';

const STATUSES_MAX = 20;
const TEXT_MAX = 300;
const BRANCH_EVERY_MS = 10_000;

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

  constructor(ctx: ExtensionContext) {
    this.cwd = ctx.cwd;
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

  stop() {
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
