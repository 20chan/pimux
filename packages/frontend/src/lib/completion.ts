import { byLengthAsc, Fzf } from 'fzf';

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
  {
    name: 'reload',
    description: 'Reload extensions, skills, prompts, themes and context files',
    source: 'pimux',
  },
] as const;

export type WebCommand =
  | { command: 'compact'; instructions: string }
  | { command: 'name'; name: string }
  | { command: 'model'; model: string }
  | { command: 'thinking'; level: string }
  | { command: 'reload' };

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
  if (/^\/reload\s*$/.test(text.trim())) {
    return { command: 'reload' };
  }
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

/** A match and the positions in its text fzf matched (for highlighting). */
export interface Matched<T> {
  item: T;
  positions: Set<number>;
}

/** The commands kept for a session, matching what is typed, as fzf ranks them (shorter names first among equals). */
export function filterCommands<T extends { name: string }>(
  commands: T[],
  query: string,
): Matched<T>[] {
  // Over the shape fzf needs (its options can't be typed for a generic list), the items cast back.
  const fzf = new Fzf<{ name: string }[]>(commands, {
    selector: (c) => c.name,
    tiebreakers: [byLengthAsc],
  });
  return fzf
    .find(query)
    .map(({ item, positions }) => ({ item: item as T, positions }));
}

/**
 * File results with the positions fzf matched in their paths: in a folder query ("src/wi") on what follows the folder,
 * otherwise on the whole path. `narrow`: drop the ones that no longer match (an older answer shown while the next
 * loads); else keep all, in the machine's order.
 */
export function matchFiles<T extends { path: string }>(
  files: T[],
  query: string,
  narrow: boolean,
): Matched<T>[] {
  const slash = query.lastIndexOf('/');
  if (slash >= 0) {
    // A folder: fzf on what follows its "/", over each entry's part after the folder (the folder itself stressed).
    const dir = query.slice(0, slash + 1);
    const rest = query.slice(slash + 1);
    const inDir = files.filter((f) => f.path.startsWith(dir));
    const folder = Array.from({ length: dir.length }, (_, i) => i);
    const found = new Map(
      new Fzf<{ path: string }[]>(inDir, {
        selector: (f) => f.path.slice(dir.length),
        tiebreakers: [byLengthAsc],
      })
        .find(rest)
        .map(
          ({ item, positions }) =>
            [
              item as T,
              new Set([
                ...folder,
                ...[...positions].map((p) => p + dir.length),
              ]),
            ] as const,
        ),
    );
    return narrow
      ? [...found].map(([item, positions]) => ({ item, positions }))
      : files.map((item) => ({
          item,
          positions: found.get(item) ?? new Set(folder),
        }));
  }
  const found = new Map(
    new Fzf<{ path: string }[]>(files, {
      selector: (f) => f.path,
      tiebreakers: [byLengthAsc],
    })
      .find(query)
      .map(({ item, positions }) => [item as T, positions] as const),
  );
  return narrow
    ? [...found].map(([item, positions]) => ({ item, positions }))
    : files.map((item) => ({ item, positions: found.get(item) ?? new Set() }));
}

/** The values of a command argument (`/model`'s models, `/thinking`'s levels) matching what is typed, as fzf ranks them. */
export function matchValues<T>(
  values: T[],
  query: string,
  text: (v: T) => string,
): Matched<T>[] {
  const fzf = new Fzf<{ v: T; t: string }[]>(
    values.map((v) => ({ v, t: text(v) })),
    { selector: (x) => x.t, tiebreakers: [byLengthAsc] },
  );
  // No query: all, in their own order (fzf would sort an empty query by length).
  return query
    ? fzf
        .find(query)
        .map(({ item, positions }) => ({ item: item.v, positions }))
    : values.map((item) => ({ item, positions: new Set<number>() }));
}
