import { Moon, Sun } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { isDark, THEME_EVENT, toggleTheme } from '#/lib/theme';

// The applied theme: it also changes with the system's and in another tab.
const subscribe = (onChange: () => void) => {
  window.addEventListener(THEME_EVENT, onChange);
  return () => window.removeEventListener(THEME_EVENT, onChange);
};

/** The header's light / dark toggle: the system's theme until clicked, kept in this browser. */
export function ThemeSwitch() {
  const dark = useSyncExternalStore(subscribe, isDark);
  const label = dark ? 'switch to light theme' : 'switch to dark theme';
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className="size-6 grid place-items-center cursor-pointer text-muted hover:text-fg"
      onClick={toggleTheme}
    >
      {dark ? <Moon size={14} /> : <Sun size={14} />}
    </button>
  );
}
