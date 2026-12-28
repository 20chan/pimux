/**
 * Light or dark, by the system or picked in this browser (`localStorage['agg-theme']`: `light` or `dark`; absent:
 * the system's). index.html's inline script applies it before the first paint; this keeps it applied.
 */

const KEY = 'agg-theme';
const system = matchMedia('(prefers-color-scheme: dark)');
/** Fired on window when the applied theme changes (widgets get the new colors). */
export const THEME_EVENT = 'agg-theme';

export function isDark() {
  const value = localStorage.getItem(KEY);
  return value === 'dark' || (value !== 'light' && system.matches);
}

function apply() {
  const dark = isDark();
  const root = document.documentElement;
  root.dataset.theme = dark ? 'dark' : 'light';
  root.style.colorScheme = dark ? 'dark' : 'light';
  // The browser's bar follows the page's own background (custom.css included), not only the system's scheme.
  const bg = getComputedStyle(root).getPropertyValue('--color-bg').trim();
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    meta.setAttribute('content', bg);
  }
  window.dispatchEvent(new Event(THEME_EVENT));
}

/** The other theme; back to the system's when that is it (it then follows the system again). */
export function toggleTheme() {
  const dark = !isDark();
  if (dark === system.matches) {
    localStorage.removeItem(KEY);
  } else {
    localStorage.setItem(KEY, dark ? 'dark' : 'light');
  }
  apply();
}

system.addEventListener('change', apply);
// Another tab picked one.
window.addEventListener('storage', (e) => e.key === KEY && apply());
apply();
