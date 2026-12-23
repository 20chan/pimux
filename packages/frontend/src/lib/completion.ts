/**
 * The composer's completions, like pi's editor: `@` searches the session's files (a folder continues the search inside
 * it, a file goes in as a plain path), `/` at the start of the prompt lists commands.
 */
export type Completion =
  | { kind: 'file'; query: string; start: number; end: number }
  | { kind: 'command'; query: string; start: number; end: number }
  /** The first argument of a command whose values pimux knows (`/model`, `/thinking`). */
  | {
      kind: 'argument';
      command: ArgumentCommand;
      query: string;
      start: number;
      end: number;
    };

/** Commands with a known set of first arguments. */
export const ARGUMENT_COMMANDS = ['model', 'thinking'] as const;
export type ArgumentCommand = (typeof ARGUMENT_COMMANDS)[number];

/** The completion the caret is in, if any. */
export function completionAt(
  text: string,
  caret: number,
): Completion | undefined {
  const before = text.slice(0, caret);
  const command = /^\/(\S*)$/.exec(before);
  if (command) {
    return { kind: 'command', query: command[1], start: 0, end: caret };
  }
  const argument = /^\/(model|thinking)\s+(\S*)$/.exec(before);
  if (argument) {
    return {
      kind: 'argument',
      command: argument[1] as ArgumentCommand,
      query: argument[2],
      start: caret - argument[2].length,
      end: caret,
    };
  }
  const file = /(^|\s)@(\S*)$/.exec(before);
  if (file) {
    const start = caret - file[2].length - 1;
    return { kind: 'file', query: file[2], start, end: caret };
  }
  return undefined;
}

/** The text with the completion replaced by `value`, and where the caret goes. */
export function applyCompletion(
  text: string,
  at: Completion,
  value: string,
  dir = false,
) {
  // A folder keeps its "@" so the search goes on inside it; a file, command or argument is done (a space after it).
  const inserted =
    at.kind === 'command' ? `/${value} ` : dir ? `@${value}` : `${value} `;
  const next = text.slice(0, at.start) + inserted + text.slice(at.end);
  return { text: next, caret: at.start + inserted.length };
}

/** pi built-ins RPC can't run, done by the web app instead (the same as the info tab's controls). */
export const WEB_COMMANDS = [
  {
    name: 'compact',
    description: 'Compact the context, optionally with instructions',
    source: 'pimux',
  },
  { name: 'name', description: 'Set the session name', source: 'pimux' },
  {
    name: 'model',
    description: 'Switch model (provider/model)',
    source: 'pimux',
  },
  { name: 'thinking', description: 'Set the thinking level', source: 'pimux' },
] as const;

export type WebCommand =
  | { command: 'compact'; instructions: string }
  | { command: 'name'; name: string }
  | { command: 'model'; model: string }
  | { command: 'thinking'; level: string };

/**
 * pi's own commands (its docs' slash-commands list). RPC prompts can't run them, so pi would hand the text to the model
 * as a prompt: the web app runs WEB_COMMANDS itself and refuses the rest.
 */
export const PI_BUILTINS = new Set([
  'settings',
  'model',
  'thinking',
  'scoped-models',
  'login',
  'logout',
  'llama',
  'new',
  'resume',
  'name',
  'session',
  'tree',
  'fork',
  'clone',
  'compact',
  'import',
  'copy',
  'export',
  'share',
  'bug',
  'trust',
  'mcp',
  'reload',
  'hotkeys',
  'changelog',
  'quit',
]);

/**
 * What the composer does with a prompt that starts with `/`: one of WEB_COMMANDS with what it needs, a pi built-in it
 * can't run (refused, with why), or nothing (it goes to pi: extension commands, prompt templates, skills, or text).
 */
export function slashAction(
  text: string,
): WebCommand | { refuse: string; complete?: ArgumentCommand } | undefined {
  const local = webCommand(text);
  if (local) {
    return local;
  }
  const name = /^\/([\w:-]+)/.exec(text.trim())?.[1];
  if (!name || !PI_BUILTINS.has(name)) {
    return undefined;
  }
  if (name === 'model' || name === 'thinking') {
    return {
      refuse: `/${name} needs a value: pick one from the list`,
      complete: name,
    };
  }
  if (name === 'name') {
    return { refuse: '/name needs the new name' };
  }
  return {
    refuse: `/${name} is one of pi's own commands, which run only in its terminal (pimux would send it to the model as text)`,
  };
}

/** A prompt that is one of WEB_COMMANDS, with what it needs; anything else goes to pi. */
export function webCommand(text: string): WebCommand | undefined {
  const m = /^\/(compact|name|model|thinking)(?:\s+([\s\S]*))?$/.exec(
    text.trim(),
  );
  if (!m) {
    return undefined;
  }
  const arg = (m[2] ?? '').trim();
  switch (m[1]) {
    case 'compact':
      return { command: 'compact', instructions: arg };
    case 'name':
      return arg ? { command: 'name', name: arg } : undefined;
    case 'model':
      return arg ? { command: 'model', model: arg } : undefined;
    default:
      return arg ? { command: 'thinking', level: arg } : undefined;
  }
}

/** How well `query` matches `text` as a subsequence (higher is better), null when it doesn't: the plugin's scoring. */
export function fuzzy(query: string, text: string): number | null {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (!q) {
    return 0;
  }
  let score = 0;
  let at = -1;
  for (const ch of q) {
    const next = t.indexOf(ch, at + 1);
    if (next < 0) {
      return null;
    }
    score += next === at + 1 ? 3 : 1;
    if (next === 0 || '/._-:'.includes(t[next - 1])) {
      score += 2;
    }
    at = next;
  }
  return score - t.length * 0.01;
}

/** The commands kept for a session, matching what is typed: names starting with it first, then the best matches. */
export function filterCommands<T extends { name: string }>(
  commands: T[],
  query: string,
): T[] {
  return commands
    .map((c) => ({ c, score: fuzzy(query, c.name) }))
    .filter((x) => x.score !== null)
    .sort(
      (a, b) =>
        Number(b.c.name.startsWith(query)) -
          Number(a.c.name.startsWith(query)) ||
        (b.score as number) - (a.score as number) ||
        a.c.name.localeCompare(b.c.name),
    )
    .map((x) => x.c);
}

/**
 * The last answer for this `@` token narrowed to what is typed now, shown while the machine answers the new query (a
 * folder query keeps that folder's entries).
 */
export function narrowFiles<T extends { path: string }>(
  files: T[],
  query: string,
): T[] {
  const slash = query.lastIndexOf('/');
  if (slash >= 0) {
    const dir = query.slice(0, slash + 1);
    const rest = query.slice(slash + 1).toLowerCase();
    return files.filter(
      (f) =>
        f.path.startsWith(dir) &&
        f.path.slice(dir.length).toLowerCase().startsWith(rest),
    );
  }
  return files.filter((f) => fuzzy(query, f.path) !== null);
}
