/** pimux's theme variables → the names a widget's frame uses (WidgetFrame.cs defines their defaults). */
const VARS = [
  ['--pi-bg', '--color-bg'],
  ['--pi-fg', '--color-fg'],
  ['--pi-muted', '--color-muted'],
  ['--pi-red', '--color-red'],
  ['--pi-green', '--color-green'],
  ['--pi-yellow', '--color-yellow'],
  ['--pi-blue', '--color-blue'],
  ['--pi-magenta', '--color-magenta'],
  ['--pi-cyan', '--color-cyan'],
  ['--pi-font', '--font-main'],
  ['--pi-mono', '--font-mono'],
] as const;

let themeCss: Promise<string> | undefined;

/**
 * The user's theme as a widget gets it: the computed variables (custom.css and dark mode included) and custom.css's
 * text, whose @import and @font-face load its web fonts in the frame too (the frame can't read the page's styles).
 */
export async function widgetTheme() {
  const style = getComputedStyle(document.documentElement);
  const vars = Object.fromEntries(
    VARS.map(([to, from]) => [to, style.getPropertyValue(from).trim()]).filter(
      ([, value]) => value,
    ),
  );
  themeCss ??= fetch('/theme/custom.css')
    .then((r) =>
      r.ok && r.headers.get('content-type')?.includes('css') ? r.text() : '',
    )
    .catch(() => '');
  return {
    vars,
    css: await themeCss,
    dark: document.documentElement.dataset.theme === 'dark',
  };
}
