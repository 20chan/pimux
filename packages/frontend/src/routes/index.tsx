import { Page } from '@pi-aggregator/design/layouts';
import { useQueries, useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import type { SortingState } from '@tanstack/react-table';
import { useState, useSyncExternalStore } from 'react';
import { PaneDivider, usePaneWidth } from '#/components/PaneDivider';
import {
  hostsQueryOptions,
  resumableQueryOptions,
  sessionsQueryOptions,
} from '#/components/queries';
import {
  FilterPanel,
  FilterSheet,
  HiddenSessions,
  SessionTable,
} from '#/components/sessions';
import {
  FILTER_COLUMNS,
  type Filter,
  filterRows,
  isActive,
  optionCounts,
  RANGES,
  type Range,
} from '#/lib/sessionFilters';
import { buildRows } from '#/lib/sessionRows';

interface SessionsSearch {
  q?: string;
  range?: Range;
  f?: Filter[];
  /** `<column>.<asc|desc>` */
  sort?: string;
}

const isFilter = (f: unknown): f is Filter => {
  const x = f as Filter;
  return (
    typeof x === 'object' &&
    x !== null &&
    x.column in FILTER_COLUMNS &&
    typeof x.operator === 'string' &&
    (typeof x.value === 'string' ||
      (Array.isArray(x.value) && x.value.every((v) => typeof v === 'string')))
  );
};

export const Route = createFileRoute('/')({
  validateSearch: (search: Record<string, unknown>): SessionsSearch => ({
    q: typeof search.q === 'string' && search.q ? search.q : undefined,
    range:
      typeof search.range === 'string' &&
      search.range in RANGES &&
      search.range !== 'all'
        ? (search.range as Range)
        : undefined,
    f:
      Array.isArray(search.f) && search.f.length > 0
        ? search.f.filter(isFilter)
        : undefined,
    sort:
      typeof search.sort === 'string' && /^\w+\.(asc|desc)$/.test(search.sort)
        ? search.sort
        : undefined,
  }),
  component: RouteComponent,
  loader: async ({ context }) => {
    await Promise.all([
      context.queryClient.ensureQueryData(sessionsQueryOptions),
      context.queryClient.ensureQueryData(hostsQueryOptions),
    ]);
  },
});

// Wide enough for the nav, a 15rem filter rail and the table side by side (xl).
const WIDE = matchMedia('(min-width: 80rem)');
const subscribeWide = (onChange: () => void) => {
  WIDE.addEventListener('change', onChange);
  return () => WIDE.removeEventListener('change', onChange);
};

function RouteComponent() {
  const [sheet, setSheet] = useState(false);
  const [paneWidth, setPaneWidth, resetPaneWidth] = usePaneWidth(
    'filters',
    300,
  );
  const wide = useSyncExternalStore(subscribeWide, () => WIDE.matches);

  const { data: sessions } = useSuspenseQuery(sessionsQueryOptions);
  const { data: hosts } = useSuspenseQuery(hostsQueryOptions);
  const search = Route.useSearch();
  const navigate = Route.useNavigate();

  const daemonHosts = hosts.filter((h) => h.daemon && h.access === 'owner');
  const disk = useQueries({
    queries: daemonHosts.map((h) => resumableQueryOptions(h.id)),
  });
  const rows = buildRows(
    hosts,
    sessions,
    new Map(daemonHosts.map((h, i) => [h.id, disk[i].data ?? []])),
  );
  const query = {
    q: search.q ?? '',
    range: search.range ?? 'all',
    filters: search.f ?? [],
  };
  const filtered = filterRows(rows, query);
  const activeFilters = new Set(
    query.filters.filter(isActive).map((f) => f.column),
  ).size;
  const [sortId, sortDir] = (search.sort ?? 'lastActiveAt.desc').split('.');
  const sorting: SortingState = [{ id: sortId, desc: sortDir === 'desc' }];

  const setSearch = (next: Partial<SessionsSearch>) =>
    navigate({ search: (prev) => ({ ...prev, ...next }), replace: true });

  if (hosts.length === 0) {
    return (
      <Page>
        <p className="text-muted">
          No machines yet. Connect one on the{' '}
          <Link to="/hosts" className="underline">
            hosts
          </Link>{' '}
          page, then start pi there.
        </p>
      </Page>
    );
  }

  const count = (list: typeof rows): number =>
    list.reduce((n, r) => n + 1 + count(r.subRows), 0);
  const setFilters = (filters: Filter[]) =>
    setSearch({ f: filters.length ? filters : undefined });
  const panel = (onClose?: () => void) => (
    <FilterPanel
      filters={query.filters}
      onChange={setFilters}
      range={query.range}
      onRange={(range) =>
        setSearch({ range: range === 'all' ? undefined : range })
      }
      hosts={[...new Set(hosts.map((h) => h.name))]}
      counts={{
        host: optionCounts(rows, query, 'host'),
        status: optionCounts(rows, query, 'status'),
      }}
      onClose={onClose}
    />
  );
  return (
    <>
      {/* Laid out like a session: the table in the middle, filters where the inspector goes. */}
      <div
        style={{ '--inspector-width': `${paneWidth}px` } as React.CSSProperties}
        className="xl:grid xl:grid-cols-[minmax(0,1fr)_auto_var(--inspector-width)]"
      >
        <div className="min-w-0 px-(--pane-x) pb-(--layout-padding)">
          <div className="sticky top-(--header-height) z-30 h-(--session-bar-height) bg-bg border-b border-muted/40 flex flex-row items-center gap-2">
            <div className="flex-1 min-w-0">
              <div className="font-bold">
                <span className="lg:hidden">sessions</span>
                <span className="max-lg:hidden">all sessions</span>
              </div>
              <div className="text-xs text-muted">
                {count(filtered)} of {count(rows)} sessions
              </div>
            </div>
            <button
              type="button"
              className="xl:hidden h-7 px-2 border border-muted/60 text-sm cursor-pointer hover:border-fg"
              aria-expanded={sheet}
              onClick={() => setSheet(true)}
            >
              filters
              {activeFilters > 0 && ` (${activeFilters})`}
            </button>
          </div>
          <div className="pt-1">
            <SessionTable
              rows={filtered}
              sorting={sorting}
              onSortingChange={(s) =>
                setSearch({
                  sort: s[0]
                    ? `${s[0].id}.${s[0].desc ? 'desc' : 'asc'}`
                    : undefined,
                })
              }
            />
          </div>
        </div>
        <PaneDivider
          label="resize filters"
          width={paneWidth}
          onResize={setPaneWidth}
          onReset={resetPaneWidth}
          invert
          className="max-xl:hidden"
        />
        <aside className="max-xl:hidden">
          <div className="sticky top-(--header-height) h-[calc(100dvh-var(--header-height))] overflow-y-auto pb-(--layout-padding)">
            {panel()}
            <HiddenSessions />
          </div>
        </aside>
      </div>
      {sheet && !wide && (
        <FilterSheet shown={count(filtered)} onClose={() => setSheet(false)}>
          {panel(() => setSheet(false))}
          <HiddenSessions />
        </FilterSheet>
      )}
    </>
  );
}
