import { useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { MAX_PAGE, PAGE_SIZES } from '../params';

export interface Column<T> {
  key: string;
  header: string;
  /** The `sort=<field>` name; the header is a button when `onSort` is also given. */
  sortKey?: string;
  render(row: T): ReactNode;
}

export interface DataTableProps<T> {
  caption: string;
  columns: Column<T>[];
  rows: T[];
  rowId(row: T): string;
  /** Names the row for its checkbox (`aria-label`). */
  rowLabel(row: T): string;
  state: 'loading' | 'error' | 'ready';
  error?: string;
  onRetry?(): void;
  emptyText?: string;
  /** Both given → a checkbox column (bulk select). */
  selected?: ReadonlySet<string>;
  onSelect?(next: Set<string>): void;
  sort?: { field: string; dir: 'asc' | 'desc' };
  onSort?(field: string): void;
  /** Offset pagination (users, events, registrations, promotions). */
  paging?: { page: number; pageSize: number; total: number; onPage(n: number): void; onPageSize(n: number): void };
  /** Cursor pagination (outbox, audit). */
  hasMore?: boolean;
  onLoadMore?(): void;
}

function Pager({ paging }: { paging: NonNullable<DataTableProps<unknown>['paging']> }) {
  const { t } = useTranslation();
  const sizeId = useId();
  const { page, pageSize, total } = paging;
  const pages = Math.min(MAX_PAGE, Math.max(1, Math.ceil(total / pageSize)));
  return (
    <nav className="pager" aria-label={t('admin.table.pagination')}>
      <span>{t('admin.table.pageInfo', { page, pages, total })}</span>
      <button type="button" disabled={page <= 1} onClick={() => paging.onPage(page - 1)}>
        {t('admin.table.prev')}
      </button>
      <button type="button" disabled={page >= pages} onClick={() => paging.onPage(page + 1)}>
        {t('admin.table.next')}
      </button>
      <label htmlFor={sizeId}>{t('admin.table.pageSize')}</label>
      <select id={sizeId} value={pageSize} onChange={(e) => paging.onPageSize(Number(e.target.value))}>
        {PAGE_SIZES.map((s) => (
          <option key={s} value={s}>
            {s}
          </option>
        ))}
      </select>
    </nav>
  );
}

/** Table with loading / error / empty states, sortable headers, bulk select and pagination (R§13 UI). */
export function DataTable<T>(p: DataTableProps<T>) {
  const { t } = useTranslation();

  if (p.state === 'loading') return <p role="status">{t('admin.state.loading')}</p>;
  if (p.state === 'error') {
    return (
      <div>
        <p role="alert">{p.error}</p>
        {p.onRetry ? (
          <button type="button" onClick={p.onRetry}>
            {t('admin.state.retry')}
          </button>
        ) : null}
      </div>
    );
  }

  const selectable = p.selected !== undefined && p.onSelect !== undefined;
  const allSelected = selectable && p.rows.length > 0 && p.rows.every((r) => p.selected?.has(p.rowId(r)));
  const toggle = (id: string) => {
    const next = new Set(p.selected);
    if (!next.delete(id)) next.add(id);
    p.onSelect?.(next);
  };
  const toggleAll = () => {
    const next = new Set(p.selected);
    for (const r of p.rows) {
      if (allSelected) next.delete(p.rowId(r));
      else next.add(p.rowId(r));
    }
    p.onSelect?.(next);
  };
  const ariaSort = (c: Column<T>) =>
    c.sortKey && p.sort?.field === c.sortKey ? (p.sort.dir === 'asc' ? 'ascending' : 'descending') : undefined;

  return (
    <div className="data-table">
      {p.rows.length === 0 ? (
        <p>{p.emptyText ?? t('admin.state.empty')}</p>
      ) : (
        <table>
          <caption className="visually-hidden">{p.caption}</caption>
          <thead>
            <tr>
              {selectable ? (
                <th>
                  <input type="checkbox" aria-label={t('admin.table.selectAll')} checked={allSelected} onChange={toggleAll} />
                </th>
              ) : null}
              {p.columns.map((c) => (
                <th key={c.key} scope="col" aria-sort={ariaSort(c)}>
                  {c.sortKey && p.onSort ? (
                    <button type="button" className="sort" onClick={() => p.onSort?.(c.sortKey as string)}>
                      {c.header}
                    </button>
                  ) : (
                    c.header
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {p.rows.map((r) => (
              <tr key={p.rowId(r)}>
                {selectable ? (
                  <td>
                    <input
                      type="checkbox"
                      aria-label={t('admin.table.selectRow', { name: p.rowLabel(r) })}
                      checked={p.selected?.has(p.rowId(r)) ?? false}
                      onChange={() => toggle(p.rowId(r))}
                    />
                  </td>
                ) : null}
                {p.columns.map((c) => (
                  <td key={c.key}>{c.render(r)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {p.paging ? <Pager paging={p.paging} /> : null}
      {p.hasMore && p.onLoadMore ? (
        <button type="button" onClick={p.onLoadMore}>
          {t('admin.table.loadMore')}
        </button>
      ) : null}
    </div>
  );
}
