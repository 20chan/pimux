import { cn } from '@pi-aggregator/design';
import { useMutation } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  type ColumnDef,
  type ExpandedState,
  flexRender,
  getCoreRowModel,
  getExpandedRowModel,
  getSortedRowModel,
  type Row,
  type SortingState,
  useReactTable,
} from '@tanstack/react-table';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { importSession } from '#/lib/api';
import type { RowStatus, SessionRow } from '#/lib/sessionRows';
import {
  formatAgo,
  formatDateShortTime,
  formatDuration,
  homePath,
  shortPath,
} from '#/lib/utils';
import { StatusDot } from '../StatusDot';
import { HideButton } from './HideButton';

// Stretches the name link over the whole row, so any cell opens the session.
// basis-0: a long name truncates on the first line instead of wrapping below the arrow.
const rowLink =
  'after:absolute after:inset-0 text-left cursor-pointer min-w-0 flex-1 basis-0 truncate';

function OpenFromDisk({ row }: { row: SessionRow }) {
  const navigate = useNavigate();
  const open = useMutation({
    mutationFn: async () => {
      const { sessionId } = await importSession(row.hostId, row.file as string);
      await navigate({
        to: '/s/$hostId/$sessionId',
        params: { hostId: row.hostId, sessionId },
      });
    },
  });
  return (
    <>
      <button
        type="button"
        className={rowLink}
        disabled={open.isPending}
        onClick={() => open.mutate()}
      >
        {open.isPending ? 'opening…' : row.label}
      </button>
      {open.error && (
        <span className="relative text-red text-xs">{open.error.message}</span>
      )}
    </>
  );
}

function ExpandButton({
  row,
  className,
}: {
  row: Row<SessionRow>;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={cn(
        'relative z-10 cursor-pointer text-muted hover:text-fg',
        className,
      )}
      aria-label={
        row.getIsExpanded() ? 'collapse subagents' : 'expand subagents'
      }
      onClick={row.getToggleExpandedHandler()}
    >
      {row.getIsExpanded() ? (
        <ChevronDown size={14} />
      ) : (
        <ChevronRight size={14} />
      )}
    </button>
  );
}

/**
 * Wide tables: an expand arrow column, then the name. Narrow ones (phones) are cards: status dot and
 * name, host · directory · time below, and the expand arrow at the end of the first line.
 */
function NameCell({ row }: { row: Row<SessionRow> }) {
  const s = row.original;
  return (
    <div
      className="flex flex-row flex-wrap items-center gap-x-1.5 min-w-0"
      style={{ paddingLeft: `${row.depth * 1.25}rem` }}
    >
      {row.getCanExpand() ? (
        <ExpandButton row={row} className="hidden @xl:block" />
      ) : (
        <span className="hidden @xl:block w-3.5 shrink-0" />
      )}
      <span className="@xl:hidden flex">
        <StatusDot status={s.status} />
      </span>
      {s.file ? (
        <OpenFromDisk row={s} />
      ) : (
        <Link
          to="/s/$hostId/$sessionId"
          params={{ hostId: s.hostId, sessionId: s.id }}
          className={rowLink}
        >
          {s.label}
        </Link>
      )}
      {row.getCanExpand() && (
        <ExpandButton
          row={row}
          className="@xl:hidden -my-1 -mr-1 size-7 flex items-center justify-center"
        />
      )}
      {/* What the narrow table hides goes on a second line under the name. */}
      <span className="@4xl:hidden basis-full pl-3.5 @xl:pl-5 min-w-0 truncate text-xs text-muted">
        <span className="@xl:hidden">{s.hostName} · </span>
        {shortPath(s.cwd)}
        <span className="@xl:hidden"> · {formatAgo(s.lastActiveAt)}</span>
      </span>
    </div>
  );
}

function StatusCell({ status }: { status: RowStatus }) {
  return (
    <span
      className={cn(
        'flex items-center gap-1.5 text-xs',
        status === 'working' && 'text-yellow',
        status === 'needs input' && 'text-red',
      )}
    >
      <StatusDot status={status} />
      {status}
    </span>
  );
}

// A minimum: rows with a second line (narrow tables) grow. The navigator matches it.
const ROW = 'h-7.5';

// Columns drop out as the table narrows, least needed first; the name column takes what is left.
interface ColumnMeta {
  right?: boolean;
  className?: string;
  /** Header width; the table is fixed-layout, so columns keep their size as rows change. */
  width?: string;
}

const time = (iso: string | null) => (iso ? new Date(iso).getTime() : -1);

// Sorting by status, descending, puts running sessions first.
const STATUS_RANK: Record<RowStatus, number> = {
  'on disk': 0,
  offline: 1,
  idle: 2,
  working: 3,
  'needs input': 4,
};

const columns: ColumnDef<SessionRow>[] = [
  {
    id: 'status',
    header: 'Status',
    accessorFn: (r) => STATUS_RANK[r.status],
    cell: ({ row }) => <StatusCell status={row.original.status} />,
    meta: {
      width: 'w-24',
      className: 'hidden @xl:table-cell',
    } satisfies ColumnMeta,
  },
  {
    id: 'label',
    header: 'Session',
    accessorFn: (r) => r.label.toLowerCase(),
    cell: ({ row }) => <NameCell row={row} />,
  },
  {
    id: 'host',
    header: 'Host',
    accessorFn: (r) => r.hostName,
    cell: ({ row }) => row.original.hostName,
    meta: {
      width: 'w-32',
      className: 'hidden @xl:table-cell',
    } satisfies ColumnMeta,
  },
  {
    id: 'cwd',
    header: 'Directory',
    accessorFn: (r) => r.cwd,
    cell: ({ row }) => (
      <span
        title={homePath(row.original.cwd)}
        className="block max-w-56 truncate"
      >
        {shortPath(row.original.cwd)}
      </span>
    ),
    meta: {
      width: 'w-44',
      className: 'hidden @4xl:table-cell',
    } satisfies ColumnMeta,
  },
  {
    id: 'createdAt',
    header: 'Created',
    accessorFn: (r) => time(r.createdAt),
    cell: ({ row }) =>
      row.original.createdAt
        ? formatDateShortTime(row.original.createdAt)
        : '—',
    meta: {
      width: 'w-40',
      className: 'hidden @6xl:table-cell',
    } satisfies ColumnMeta,
  },
  {
    id: 'lastActiveAt',
    header: 'Last active',
    accessorFn: (r) => time(r.lastActiveAt),
    cell: ({ row }) => (
      <span title={formatDateShortTime(row.original.lastActiveAt)}>
        {formatAgo(row.original.lastActiveAt)}
      </span>
    ),
    meta: {
      width: 'w-40',
      className: 'hidden @xl:table-cell',
    } satisfies ColumnMeta,
  },
  {
    id: 'duration',
    header: 'Duration',
    accessorFn: (r) => r.durationMs ?? -1,
    cell: ({ row }) =>
      row.original.durationMs === null
        ? '—'
        : formatDuration(row.original.durationMs),
    meta: {
      width: 'w-24',
      className: 'hidden @5xl:table-cell',
    } satisfies ColumnMeta,
  },
  {
    id: 'prompts',
    header: 'Traces',
    accessorFn: (r) => r.prompts,
    meta: {
      width: 'w-20',
      right: true,
      className: 'hidden @2xl:table-cell',
    } satisfies ColumnMeta,
  },
  {
    id: 'actions',
    header: '',
    enableSorting: false,
    cell: ({ row }) => <HideButton row={row.original} />,
    meta: {
      right: true,
      width: 'w-12',
      className: 'hidden @xl:table-cell',
    } satisfies ColumnMeta,
  },
];

export interface SessionTableProps {
  rows: SessionRow[];
  sorting: SortingState;
  onSortingChange: (sorting: SortingState) => void;
}

export function SessionTable({
  rows,
  sorting,
  onSortingChange,
}: SessionTableProps) {
  const [expanded, setExpanded] = useState<ExpandedState>({});
  const table = useReactTable({
    data: rows,
    columns,
    state: { sorting, expanded },
    onSortingChange: (updater) =>
      onSortingChange(
        typeof updater === 'function' ? updater(sorting) : updater,
      ),
    onExpandedChange: setExpanded,
    getSubRows: (r) => r.subRows,
    getRowId: (r) => `${r.hostId}/${r.id}`,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getExpandedRowModel: getExpandedRowModel(),
    enableSortingRemoval: false,
    sortDescFirst: true,
  });

  return (
    <div className="@container">
      <table className="w-full table-fixed text-sm border-collapse">
        {/* Phones show cards, which need no column names. */}
        <thead className="@max-xl:hidden">
          {table.getHeaderGroups().map((group) => (
            <tr key={group.id}>
              {group.headers.map((header) => {
                const meta = header.column.columnDef.meta as
                  | ColumnMeta
                  | undefined;
                const sorted = header.column.getIsSorted();
                return (
                  <th
                    key={header.id}
                    className={cn(
                      'font-normal text-muted h-7 pr-3 whitespace-nowrap',
                      meta?.right ? 'text-right' : 'text-left',
                      // Lines the header up with the names, past the expand arrow.
                      header.column.id === 'label' && 'pl-5',
                      meta?.width,
                      meta?.className,
                    )}
                  >
                    <button
                      type="button"
                      className="cursor-pointer hover:text-fg inline-flex items-center gap-0.5"
                      onClick={header.column.getToggleSortingHandler()}
                    >
                      {flexRender(
                        header.column.columnDef.header,
                        header.getContext(),
                      )}
                      {sorted === 'asc' && <ArrowUp size={12} />}
                      {sorted === 'desc' && <ArrowDown size={12} />}
                    </button>
                  </th>
                );
              })}
            </tr>
          ))}
        </thead>
        <tbody>
          {table.getRowModel().rows.map((row) => (
            <tr
              key={row.id}
              className={cn(ROW, 'group relative hover:bg-fg/6')}
            >
              {row.getVisibleCells().map((cell) => {
                const meta = cell.column.columnDef.meta as
                  | ColumnMeta
                  | undefined;
                return (
                  <td
                    key={cell.id}
                    className={cn(
                      'pr-3 whitespace-nowrap overflow-hidden text-ellipsis @max-4xl:py-1',
                      cell.column.id !== 'label' && 'text-muted',
                      meta?.right && 'text-right tabular-nums',
                      meta?.className,
                    )}
                  >
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </td>
                );
              })}
            </tr>
          ))}
          {rows.length === 0 && (
            <tr>
              <td colSpan={columns.length} className="py-4 text-muted">
                No sessions match.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
