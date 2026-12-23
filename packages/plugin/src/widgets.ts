import { createHash } from 'node:crypto';
import { type FSWatcher, watch } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * HTML widgets are files the agents write with their usual tools: `<dir>/<name>/widget.html`, with an optional
 * `widget.json` ({ title, description }). Global ones live in `~/.pi/agent/widgets` (scope "global"), a project's in
 * `<project>/.pi/widgets` (scope: the project's folder). The plugin uploads each change; the server keeps every
 * version and skips an upload the same as the newest (several pi on a machine watch the same folders).
 */
export const WIDGET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const WIDGET_MAX_BYTES = 2 * 1024 * 1024;
export const GLOBAL = 'global';

export interface WidgetFiles {
  name: string;
  title?: string;
  description?: string;
  html: string;
  hash: string;
}

export interface WidgetScope {
  /** "global", or the project's folder. */
  scope: string;
  dir: string;
}

export const globalWidgets = (agentDir: string): WidgetScope => ({
  scope: GLOBAL,
  dir: join(agentDir, 'widgets'),
});

/** The widgets that come with the plugin (its `widgets` folder, beside `src` and `dist`): every session lists them. */
export const builtinWidgets = (): WidgetScope => ({
  scope: 'builtin',
  dir: fileURLToPath(new URL('../widgets', import.meta.url)),
});

export const projectWidgets = (cwd: string): WidgetScope => ({
  scope: cwd,
  dir: join(cwd, '.pi', 'widgets'),
});

/** One widget's files, or null when it has none (or they are too big). */
export async function readWidget(
  dir: string,
  name: string,
): Promise<WidgetFiles | null> {
  if (!WIDGET_NAME.test(name)) {
    return null;
  }
  const folder = join(dir, name);
  const info = await stat(join(folder, 'widget.html')).catch(() => null);
  if (!info?.isFile() || info.size > WIDGET_MAX_BYTES) {
    return null;
  }
  const html = await readFile(join(folder, 'widget.html'), 'utf8');
  let meta: { title?: unknown; description?: unknown } = {};
  try {
    meta = JSON.parse(await readFile(join(folder, 'widget.json'), 'utf8'));
  } catch {
    // no manifest, or not JSON: the folder name is the title
  }
  const title = typeof meta.title === 'string' ? meta.title : undefined;
  const description =
    typeof meta.description === 'string' ? meta.description : undefined;
  const hash = createHash('sha256')
    .update(html)
    .update(`\0${title ?? ''}\0${description ?? ''}`)
    .digest('hex');
  return { name, title, description, html, hash };
}

/** The widget folders `dir` holds (a valid name and a widget.html, of any size); none when it doesn't exist. */
export async function widgetNames(dir: string): Promise<string[]> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const present = await Promise.all(
    names.map(async (name) =>
      WIDGET_NAME.test(name) &&
      (await stat(join(dir, name, 'widget.html')).catch(() => null))?.isFile()
        ? name
        : null,
    ),
  );
  return present.filter((n): n is string => n !== null).sort();
}

export async function readWidgets(dir: string): Promise<WidgetFiles[]> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const widgets = await Promise.all(names.map((name) => readWidget(dir, name)));
  return widgets.filter((w): w is WidgetFiles => w !== null);
}

const RESCAN_MS = 15_000;
const DEBOUNCE_MS = 300;

/** Watches widget folders and uploads what changed; a rescan now and then catches folders made later. */
export class WidgetSync {
  /** scope \0 name → the hash last uploaded from this process. */
  private sent = new Map<string, string>();
  /** scope → the folder names last reported (a deleted folder hides its widget). */
  private reported = new Map<string, string>();
  private watchers: FSWatcher[] = [];
  private timer: NodeJS.Timeout | null = null;
  private interval: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private again = false;

  private readonly scopes: WidgetScope[];
  private readonly call: (method: string, params: unknown) => Promise<unknown>;

  constructor(
    scopes: WidgetScope[],
    call: (method: string, params: unknown) => Promise<unknown>,
  ) {
    this.scopes = scopes;
    this.call = call;
  }

  start() {
    this.interval = setInterval(() => this.schedule(), RESCAN_MS);
    this.interval.unref();
    this.watch();
  }

  stop() {
    if (this.interval) {
      clearInterval(this.interval);
    }
    if (this.timer) {
      clearTimeout(this.timer);
    }
    for (const w of this.watchers) {
      w.close();
    }
    this.watchers = [];
  }

  /** After a (re)connect the server may lack anything: upload all again (it skips what it has). */
  onConnected() {
    this.sent.clear();
    this.reported.clear();
    this.schedule();
  }

  /** Uploads one widget now, for a tool that shows it. Answers its server id and version. */
  async upload(scope: WidgetScope, name: string) {
    const files = await readWidget(scope.dir, name);
    if (!files) {
      return null;
    }
    const answer = (await this.call('widget.upload', {
      scope: scope.scope,
      ...files,
    })) as { id: string; version: number };
    this.sent.set(`${scope.scope}\0${name}`, files.hash);
    return answer;
  }

  private watch() {
    for (const w of this.watchers) {
      w.close();
    }
    this.watchers = [];
    for (const { dir } of this.scopes) {
      try {
        const w = watch(dir, { recursive: true }, () => this.schedule());
        w.on('error', () => w.close());
        this.watchers.push(w);
      } catch {
        // not there yet: the rescan finds it
      }
    }
  }

  private schedule() {
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.sync();
    }, DEBOUNCE_MS);
    this.timer.unref();
  }

  private async sync() {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = (async () => {
      if (this.watchers.length < this.scopes.length) {
        this.watch();
      }
      for (const scope of this.scopes) {
        for (const files of await readWidgets(scope.dir)) {
          const key = `${scope.scope}\0${files.name}`;
          if (this.sent.get(key) === files.hash) {
            continue;
          }
          try {
            await this.call('widget.upload', { scope: scope.scope, ...files });
            this.sent.set(key, files.hash);
          } catch {
            // offline or refused: the next rescan tries again
          }
        }
        const names = await widgetNames(scope.dir);
        const list = names.join('\0');
        if (this.reported.get(scope.scope) !== list) {
          try {
            await this.call('widget.present', { scope: scope.scope, names });
            this.reported.set(scope.scope, list);
          } catch {
            // the next rescan tries again
          }
        }
      }
    })();
    await this.running;
    this.running = null;
    if (this.again) {
      this.again = false;
      await this.sync();
    }
  }
}
