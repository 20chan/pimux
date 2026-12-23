/** A theme color an ANSI color maps to, or 'muted' for dim/grey text. */
export type AnsiColor =
  'red' | 'green' | 'yellow' | 'blue' | 'magenta' | 'cyan' | 'muted';

export interface AnsiSegment {
  text: string;
  color?: AnsiColor;
}

const BASIC: (AnsiColor | undefined)[] = [
  undefined,
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  undefined,
];

/** The theme color nearest an RGB color: greys are muted (or plain when bright), the rest by hue. */
export function nearest(
  r: number,
  g: number,
  b: number,
): AnsiColor | undefined {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max - min < 40) {
    return max > 200 ? undefined : 'muted';
  }
  let hue: number;
  if (max === r) {
    hue = ((g - b) / (max - min) + 6) % 6;
  } else if (max === g) {
    hue = (b - r) / (max - min) + 2;
  } else {
    hue = (r - g) / (max - min) + 4;
  }
  const deg = hue * 60;
  return deg < 20 || deg >= 330
    ? 'red'
    : deg < 70
      ? 'yellow'
      : deg < 160
        ? 'green'
        : deg < 200
          ? 'cyan'
          : deg < 260
            ? 'blue'
            : 'magenta';
}

function color256(n: number): AnsiColor | undefined {
  if (n < 8) {
    return BASIC[n];
  }
  if (n < 16) {
    return n === 8 ? 'muted' : BASIC[n - 8];
  }
  if (n >= 232) {
    return n < 250 ? 'muted' : undefined;
  }
  const c = n - 16;
  const v = (x: number) => (x === 0 ? 0 : 55 + x * 40);
  return nearest(v(Math.floor(c / 36)), v(Math.floor(c / 6) % 6), v(c % 6));
}

/**
 * Text with ANSI escapes (what pi extensions put in their footer status) as segments in theme colors. Other escapes
 * are dropped; only the foreground color and dim are kept.
 */
export function parseAnsi(text: string): AnsiSegment[] {
  const out: AnsiSegment[] = [];
  let color: AnsiColor | undefined;
  let dim = false;
  const push = (t: string) => {
    if (!t) {
      return;
    }
    const c = color ?? (dim ? 'muted' : undefined);
    const last = out.at(-1);
    if (last && last.color === c) {
      last.text += t;
    } else {
      out.push(c ? { text: t, color: c } : { text: t });
    }
  };
  // CSI (colors among them), OSC (links, titles) and two-byte escapes; ESC is built so no control character is in
  // the source.
  const esc = String.fromCharCode(27);
  const bel = String.fromCharCode(7);
  const re = new RegExp(
    `${esc}\\[([0-9;]*)([A-Za-z])|${esc}\\][^${bel}${esc}]*(?:${bel}|${esc}\\\\)|${esc}.`,
    'g',
  );
  let at = 0;
  for (const m of text.matchAll(re)) {
    push(text.slice(at, m.index));
    at = (m.index ?? 0) + m[0].length;
    if (m[2] !== 'm') {
      continue;
    }
    const codes = (m[1] || '0').split(';').map(Number);
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i];
      if (c === 0) {
        color = undefined;
        dim = false;
      } else if (c === 2) {
        dim = true;
      } else if (c === 22) {
        dim = false;
      } else if (c === 39) {
        color = undefined;
      } else if (c >= 30 && c <= 37) {
        color = BASIC[c - 30];
      } else if (c >= 90 && c <= 97) {
        color = c === 90 ? 'muted' : BASIC[c - 90];
      } else if (c === 38 && codes[i + 1] === 5) {
        color = color256(codes[i + 2] ?? 0);
        i += 2;
      } else if (c === 38 && codes[i + 1] === 2) {
        color = nearest(
          codes[i + 2] ?? 0,
          codes[i + 3] ?? 0,
          codes[i + 4] ?? 0,
        );
        i += 4;
      } else if (c === 48 && (codes[i + 1] === 5 || codes[i + 1] === 2)) {
        i += codes[i + 1] === 5 ? 2 : 4;
      }
    }
  }
  push(text.slice(at));
  return out;
}
