import { execFile } from 'node:child_process';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RESOURCES = ['extensions', 'skills', 'prompts', 'themes'] as const;
const TIMEOUT_MS = 5 * 60_000;

type Entry = string | ({ source: string } & Record<string, unknown>);

export interface PackageInfo {
  source: string;
  /** Off: listed with every resource type empty, so it stays installed and loads nothing. */
  enabled: boolean;
  /** On, but narrowed to some of its resources (pi's object form). */
  filtered: boolean;
  /** This plugin itself: without it the machine's terminal pi stop reaching pimux. */
  pimux: boolean;
  /** npm and git ones are downloaded, so `pi update` can update them; a local path is what it is. */
  kind: 'npm' | 'git' | 'local';
  /** Its package.json version where it is installed (undefined: not installed, or none). */
  version?: string;
}

const kindOf = (source: string): PackageInfo['kind'] =>
  source.startsWith('npm:')
    ? 'npm'
    : source.startsWith('git:') || /^(https?|ssh|git):\/\//.test(source)
      ? 'git'
      : 'local';

/** pi's own package manager for this machine's settings: install paths and update checks the way `pi update` sees them. */
async function packageManager(agentDir: string) {
  const { DefaultPackageManager, SettingsManager } = await import(
    '@earendil-works/pi-coding-agent'
  );
  return new DefaultPackageManager({
    cwd: agentDir,
    agentDir,
    settingsManager: SettingsManager.create(agentDir, agentDir),
  });
}

async function versionAt(path: string | undefined) {
  if (!path) {
    return undefined;
  }
  try {
    const version = JSON.parse(
      await readFile(join(path, 'package.json'), 'utf8'),
    ).version;
    return typeof version === 'string' ? version : undefined;
  } catch {
    return undefined;
  }
}

/** Sources with a newer version than installed (npm, git; pinned and local ones never). Asks the network. */
export async function packageUpdates(agentDir: string): Promise<string[]> {
  const updates = await (
    await packageManager(agentDir)
  ).checkForAvailableUpdates();
  return updates.map((u) => u.source);
}

/** `pi --version` of the pi this daemon starts. */
export async function piVersionOf(piBin: string) {
  try {
    return (await runPi(piBin, ['--version'])).output.split('\n')[0].trim();
  } catch {
    return undefined;
  }
}

const sourceOf = (e: Entry) => (typeof e === 'string' ? e : e.source);
const isOff = (e: Entry) =>
  typeof e !== 'string' &&
  RESOURCES.every(
    (r) => Array.isArray(e[r]) && (e[r] as unknown[]).length === 0,
  );

// The package folder this code runs from (src/ or dist/ is one level below it).
const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function isPimux(source: string, settingsDir: string) {
  const path =
    source.startsWith('npm:') ||
    source.includes('://') ||
    source.startsWith('git:')
      ? null
      : isAbsolute(source)
        ? source
        : resolve(settingsDir, source);
  return path === pluginRoot || /(^|[/:])pimux$/.test(source);
}

async function readSettings(file: string) {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as {
      packages?: Entry[];
    } & Record<string, unknown>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {};
    }
    throw new Error(`can't read ${file}: ${(error as Error).message}`);
  }
}

export async function listPackages(agentDir: string): Promise<PackageInfo[]> {
  const file = join(agentDir, 'settings.json');
  const settings = await readSettings(file);
  const pm = await packageManager(agentDir).catch(() => null);
  return Promise.all(
    (settings.packages ?? []).map(async (e) => ({
      source: sourceOf(e),
      enabled: !isOff(e),
      filtered: typeof e !== 'string' && !isOff(e),
      pimux: isPimux(sourceOf(e), agentDir),
      kind: kindOf(sourceOf(e)),
      version: await versionAt(pm?.getInstalledPath(sourceOf(e), 'user')),
    })),
  );
}

/** Turns a package off (every resource type empty) or back on (the plain source), keeping the rest of settings. */
export async function setPackageEnabled(
  agentDir: string,
  source: string,
  enabled: boolean,
) {
  const file = join(agentDir, 'settings.json');
  const settings = await readSettings(file);
  const packages = settings.packages ?? [];
  const index = packages.findIndex((e) => sourceOf(e) === source);
  if (index < 0) {
    throw new Error(`no package ${source} in ${file}`);
  }
  packages[index] = enabled
    ? source
    : { source, ...Object.fromEntries(RESOURCES.map((r) => [r, []])) };
  // Written whole and renamed into place: pi reading it meanwhile sees the old file or the new one.
  const temp = `${file}.pimux-${process.pid}`;
  await writeFile(
    temp,
    `${JSON.stringify({ ...settings, packages }, null, 2)}\n`,
  );
  await rename(temp, file);
}

/** `pi install|remove <source>`, `pi update <source>|--extensions|self`: arguments, no shell. Answers what pi printed. */
export function runPi(
  piBin: string,
  args: string[],
): Promise<{ output: string }> {
  return new Promise((resolvePromise, reject) =>
    execFile(
      piBin,
      args,
      { timeout: TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const output = `${stdout}${stderr}`.trim().slice(-8000);
        return error
          ? reject(new Error(output || error.message))
          : resolvePromise({ output });
      },
    ),
  );
}

export function checkSource(source: unknown): string {
  if (
    typeof source !== 'string' ||
    source.trim() === '' ||
    source.length > 500 ||
    /[\n\r\0]/.test(source) ||
    source.startsWith('-')
  ) {
    throw new Error(
      'source is one package: npm:<name>, git:<repo>, a URL or a path',
    );
  }
  return source.trim();
}
