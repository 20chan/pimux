import { cn } from '@pi-aggregator/design';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation, useNavigate } from '@tanstack/react-router';
import { Bot, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Me } from '#/lib/dtos';
import { homePath } from '#/lib/utils';
import { PaneDivider, usePaneWidth } from '../PaneDivider';
import { hostsQueryOptions, sessionsQueryOptions } from '../queries';
import { StatusDot } from '../StatusDot';
import { NewSessionButton, useHostEvents } from '../sessions';
import { SessionNav } from './SessionNav';
import { ThemeSwitch } from './ThemeSwitch';

type Section = 'sessions' | 'machines' | 'settings';
const SECTIONS: { id: Section; to: string; glyph: string }[] = [
  { id: 'sessions', to: '/', glyph: '≡' },
  { id: 'machines', to: '/hosts', glyph: '▣' },
  { id: 'settings', to: '/settings', glyph: '⚙' },
];

const sectionOf = (path: string): Section =>
  path.startsWith('/hosts')
    ? 'machines'
    : path.startsWith('/settings')
      ? 'settings'
      : 'sessions';

function Brand() {
  return (
    <Link to="/" className="flex items-center gap-1.5 min-w-0 font-bold">
      <Bot className="size-4.5 shrink-0" />
      <span className="text-base leading-normal truncate">pimux</span>
    </Link>
  );
}

/** Center search: filters the all-sessions table; ⌘K / Ctrl+K focuses it from anywhere. */
function Search() {
  const navigate = useNavigate();
  const location = useLocation();
  const input = useRef<HTMLInputElement>(null);
  const q =
    location.pathname === '/'
      ? ((location.search as { q?: string }).q ?? '')
      : '';
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        input.current?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return (
    <label className="w-full lg:w-[min(35rem,40vw)] h-7 flex items-center gap-2 border border-muted/60 px-2 text-sm focus-within:border-fg">
      <input
        ref={input}
        type="search"
        // 16px on phones: iOS zooms into smaller inputs on focus.
        className="flex-1 min-w-0 bg-transparent focus:outline-none max-lg:text-base"
        placeholder="search sessions…"
        aria-label="search sessions"
        value={q}
        onChange={(e) =>
          navigate({
            to: '/',
            search: (prev) => ({ ...prev, q: e.target.value || undefined }),
            replace: true,
          })
        }
      />
      <kbd className="max-lg:hidden border border-muted/60 px-1 text-xs text-muted font-[inherit]">
        ⌘K
      </kbd>
    </label>
  );
}

function SideTabs({
  section,
  onFold,
}: {
  section: Section;
  onFold: () => void;
}) {
  return (
    <nav className="h-9 shrink-0 grid grid-cols-[1fr_1fr_1fr_auto] text-sm">
      {SECTIONS.map((s) => (
        <Link
          key={s.id}
          to={s.to}
          className={cn(
            'flex items-center justify-center',
            section === s.id
              ? 'text-fg shadow-[inset_0_-1px_0_var(--color-muted)]'
              : 'text-muted hover:text-fg',
          )}
        >
          {s.id}
        </Link>
      ))}
      <button
        type="button"
        title="fold the navigator"
        aria-label="fold the navigator"
        className="w-9 grid place-items-center cursor-pointer text-muted hover:text-fg"
        onClick={onFold}
      >
        <PanelLeftClose size={15} />
      </button>
    </nav>
  );
}

/** The navigator folded: unfold, the sections by their glyphs, and a new session. */
function FoldedNav({
  section,
  onUnfold,
}: {
  section: Section;
  onUnfold: () => void;
}) {
  return (
    <>
      <button
        type="button"
        title="unfold the navigator"
        aria-label="unfold the navigator"
        className="h-9 shrink-0 grid place-items-center cursor-pointer text-muted hover:text-fg"
        onClick={onUnfold}
      >
        <PanelLeftOpen size={15} />
      </button>
      <nav className="flex-1 flex flex-col">
        {SECTIONS.map((s) => (
          <Link
            key={s.id}
            to={s.to}
            title={s.id}
            aria-label={s.id}
            className={cn(
              'h-9 grid place-items-center',
              section === s.id
                ? 'text-fg bg-fg/6 shadow-[inset_2px_0_0_var(--color-muted)]'
                : 'text-muted hover:text-fg',
            )}
          >
            {s.glyph}
          </Link>
        ))}
      </nav>
      <div className="p-1.5 border-t border-muted">
        <NewSession above folded />
      </div>
    </>
  );
}

function MachinesNav() {
  const hosts = useQuery(hostsQueryOptions).data ?? [];
  const selected = useLocation().search.host as string | undefined;
  // Rows as the session navigator's: same height, dot and right-hand note.
  return (
    <div className="py-1.5">
      {hosts
        .filter((h) => !h.revokedAt)
        .map((h) => (
          <Link
            key={h.id}
            to="/hosts"
            search={{ host: h.id }}
            className={cn(
              'h-7.5 flex items-center gap-2.5 px-(--pane-x) text-sm',
              selected === h.id
                ? 'bg-fg/6 shadow-[inset_2px_0_0_var(--color-muted)] text-fg'
                : 'text-fg/80 hover:bg-fg/4',
            )}
          >
            <StatusDot status={h.online ? 'idle' : 'offline'} quiet />
            <span className="flex-1 truncate">{h.name}</span>
            <span className="text-xs text-muted">
              {h.online ? (h.daemon ? 'daemon' : 'online') : 'offline'}
            </span>
          </Link>
        ))}
    </div>
  );
}

function SettingsNav({ me }: { me: Me }) {
  const { pathname } = useLocation();
  const items = [
    { to: '/settings', label: 'account' },
    ...(me.role === 'admin' ? [{ to: '/settings/admin', label: 'admin' }] : []),
  ];
  return (
    <div className="py-1.5">
      {items.map((item) => (
        <Link
          key={item.to}
          to={item.to}
          className={cn(
            'h-8 flex items-center px-(--pane-x) text-sm',
            pathname === item.to
              ? 'bg-fg/6 shadow-[inset_2px_0_0_var(--color-muted)] text-fg'
              : 'text-fg/80 hover:bg-fg/4',
          )}
        >
          {item.label}
        </Link>
      ))}
    </div>
  );
}

function NewSession({
  above,
  compact,
  folded,
}: {
  above?: boolean;
  compact?: boolean;
  /** In the folded navigator: a "+" only. */
  folded?: boolean;
}) {
  const hosts = useQuery(hostsQueryOptions).data ?? [];
  const sessions = useQuery(sessionsQueryOptions).data ?? [];
  // Each machine's own recent folders, newest first.
  const recentCwds: Record<string, string[]> = {};
  for (const s of [...sessions].sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  )) {
    recentCwds[s.hostId] ??= [];
    const list = recentCwds[s.hostId];
    const cwd = homePath(s.cwd);
    if (!list.includes(cwd) && list.length < 30) {
      list.push(cwd);
    }
  }
  return (
    <NewSessionButton
      hosts={hosts}
      recentCwds={recentCwds}
      above={above}
      label={
        folded ? (
          <>
            <span aria-hidden>+</span>
            <span className="sr-only">new session</span>
          </>
        ) : compact ? (
          '+ new'
        ) : (
          '+ new session'
        )
      }
      buttonClassName={
        compact
          ? 'h-7 px-2 border border-fg text-sm cursor-pointer'
          : 'w-full h-7 border border-muted/60 text-sm text-muted cursor-pointer hover:text-fg hover:border-fg'
      }
    />
  );
}

/**
 * Top bar, then (from lg) the navigator beside the page; phones get a bottom tab bar instead.
 * The page scrolls the window: the side columns stick, so the session view's scroll logic holds.
 */
export function AppShell({
  me,
  children,
}: {
  me: Me | null;
  children: React.ReactNode;
}) {
  const { pathname } = useLocation();
  const section = sectionOf(pathname);
  const inSession = pathname.startsWith('/s/');
  const [navWidth, setNavWidth, resetNavWidth] = usePaneWidth('nav', 300);
  useEffect(() => {
    document.documentElement.toggleAttribute('data-session', inSession);
  }, [inSession]);

  return (
    <div className="isolate w-full [--pane-x:var(--layout-padding)]">
      <header
        className={cn(
          'fixed inset-x-0 top-0 z-100 h-10 bg-bg border-b border-fg px-(--pane-x) flex items-center justify-between gap-3 lg:grid lg:grid-cols-[1fr_auto_1fr]',
          inSession && 'max-lg:hidden',
        )}
      >
        <Brand />
        {me ? (
          <span className="max-lg:flex-1 max-lg:min-w-0">
            <Search />
          </span>
        ) : (
          <span />
        )}
        <span className="justify-self-end shrink-0 text-sm flex flex-row items-center gap-3">
          <ThemeSwitch />
          {me && (
            <>
              <span className="lg:hidden">
                {section === 'sessions' && <NewSession compact />}
              </span>
              <Link
                to="/settings"
                className="max-lg:hidden text-muted hover:text-fg"
                title={me.email}
              >
                {me.name}
              </Link>
            </>
          )}
        </span>
      </header>
      {me ? (
        <SignedIn
          me={me}
          section={section}
          inSession={inSession}
          navWidth={navWidth}
          setNavWidth={setNavWidth}
          resetNavWidth={resetNavWidth}
        >
          {children}
        </SignedIn>
      ) : (
        <div className="pt-(--header-height)">{children}</div>
      )}
    </div>
  );
}

const FOLDED_KEY = 'agg-nav-folded';
const FOLDED_WIDTH = '2.5rem';

function SignedIn({
  me,
  section,
  inSession,
  navWidth,
  setNavWidth,
  resetNavWidth,
  children,
}: {
  me: Me;
  section: Section;
  inSession: boolean;
  navWidth: number;
  setNavWidth: (px: number) => void;
  resetNavWidth: () => void;
  children: React.ReactNode;
}) {
  useHostEvents();
  // Remembered in this browser; from lg only (phones have the bottom tabs).
  const [folded, setFolded] = useState(
    () => localStorage.getItem(FOLDED_KEY) === '1',
  );
  const fold = (next: boolean) => {
    if (next) {
      localStorage.setItem(FOLDED_KEY, '1');
    } else {
      localStorage.removeItem(FOLDED_KEY);
    }
    setFolded(next);
  };
  return (
    <>
      <div
        style={
          {
            '--nav-width': folded ? FOLDED_WIDTH : `${navWidth}px`,
          } as React.CSSProperties
        }
        className={cn(
          'min-h-dvh pt-(--header-height) lg:grid lg:grid-cols-[var(--nav-width)_auto_minmax(0,1fr)]',
          !inSession && 'max-lg:pb-14',
        )}
      >
        <aside className="max-lg:hidden">
          {/* z-20: sticky makes a stacking context; the new-session menu must open over the page. */}
          <div className="sticky z-20 top-(--header-height) h-[calc(100dvh-var(--header-height))] flex flex-col bg-bg">
            {folded ? (
              <FoldedNav section={section} onUnfold={() => fold(false)} />
            ) : (
              <>
                <SideTabs section={section} onFold={() => fold(true)} />
                <div className="flex-1 min-h-0 overflow-y-auto">
                  {section === 'sessions' && <SessionNav />}
                  {section === 'machines' && <MachinesNav />}
                  {section === 'settings' && <SettingsNav me={me} />}
                </div>
                <div className="p-(--pane-x) border-t border-muted">
                  <NewSession above />
                </div>
              </>
            )}
          </div>
        </aside>
        {folded ? (
          // The divider's line, without resizing: a folded navigator has one width.
          <div className="max-lg:hidden w-(--layout-padding) border-l border-muted" />
        ) : (
          <PaneDivider
            label="resize navigator"
            width={navWidth}
            onResize={setNavWidth}
            onReset={resetNavWidth}
            className="max-lg:hidden"
          />
        )}
        <main className="min-w-0">{children}</main>
      </div>
      {!inSession && (
        <nav className="lg:hidden fixed inset-x-0 bottom-0 z-90 h-14 bg-bg border-t border-muted grid grid-cols-3 pb-[env(safe-area-inset-bottom)]">
          {SECTIONS.map((s) => (
            <Link
              key={s.id}
              to={s.to}
              className={cn(
                'flex flex-col items-center justify-center gap-0.5 text-[0.8125rem]',
                section === s.id
                  ? 'text-fg font-bold shadow-[inset_0_2px_0_var(--color-fg)]'
                  : 'text-muted',
              )}
            >
              <span className="text-base leading-none font-normal">
                {s.glyph}
              </span>
              {s.id}
            </Link>
          ))}
        </nav>
      )}
    </>
  );
}
