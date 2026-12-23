/**
 * "~/repo/app" for a path under a home directory (/home/<user>, /Users/<user>, /root). The host
 * daemon expands "~" again, so these can go back into "new session".
 */
export function homePath(path: string): string {
  return path.replace(/^(\/home\/[^/]+|\/Users\/[^/]+|\/root)(?=\/|$)/, '~');
}

/** Last two segments of a cwd: enough to recognize a project on a phone. */
export function shortPath(path: string): string {
  const home = homePath(path);
  const parts = home.split('/').filter(Boolean);
  return parts.length <= 2 ? home : `…/${parts.slice(-2).join('/')}`;
}

/**
 * A Markdown link as pi's terminal shows it: only web and mail links open (in the browser); any other target, such as a
 * code path (`src/a.ts#L10`), is printed after the text unless the text already shows it.
 */
export function linkParts(
  href: string | undefined,
  text: string,
): { url?: string; target?: string } {
  if (href && /^(https?|mailto):/i.test(href)) {
    return { url: href };
  }
  return href && href !== text && `mailto:${text}` !== href
    ? { target: href }
    : {};
}
