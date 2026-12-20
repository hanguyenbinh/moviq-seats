import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';

export const PAGE_SIZES = [20, 50, 100] as const;
export const MAX_PAGE = 500;

export interface SortState {
  field: string;
  dir: 'asc' | 'desc';
}

/** `from` / `to` pickers hold a day (`YYYY-MM-DD`) in the URL; the API gets instants (R§13: `from` inclusive, `to` exclusive). */
const START_FILTERS = new Set(['from', 'createdFrom']);
const END_FILTERS = new Set(['to', 'createdTo']);

function localDay(day: string, plusDays: number): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return undefined;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + plusDays);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

/** Midnight at the start of the picked day, in the browser time zone. */
export const dayStart = (day: string): string | undefined => localDay(day, 0);
/** Midnight at the start of the day after the picked day: the exclusive `to` (R§13). */
export const dayAfter = (day: string): string | undefined => localDay(day, 1);

/** Filter values as API query parameters, in filter order; empty values are left out. */
export function filterQuery(values: Record<string, string>): URLSearchParams {
  const out = new URLSearchParams();
  for (const [name, raw] of Object.entries(values)) {
    if (!raw) continue;
    const v = START_FILTERS.has(name) ? dayStart(raw) : END_FILTERS.has(name) ? dayAfter(raw) : raw;
    if (v !== undefined) out.set(name, v);
  }
  return out;
}

export interface ListParams {
  values: Record<string, string>;
  sort: SortState | undefined;
  page: number;
  pageSize: number;
  setFilters(values: Record<string, string>): void;
  setSort(field: string): void;
  setPage(page: number): void;
  setPageSize(size: number): void;
}

const urlKey = (prefix: string, name: string) => (prefix ? prefix + name[0].toUpperCase() + name.slice(1) : name);

/**
 * Filters, sort, page and page size of an admin list, kept in the URL query (FR-035). A bad value in the URL means
 * the default. `prefix` keeps a second list on the same page apart (`regQ`, `regPage`, …).
 */
export function useListParams(o: { filters: readonly string[]; sorts?: readonly string[]; prefix?: string }): ListParams {
  const [sp, setSp] = useSearchParams();
  const { filters, sorts = [], prefix = '' } = o;
  const k = useCallback((name: string) => urlKey(prefix, name), [prefix]);

  const values = useMemo(() => Object.fromEntries(filters.map((n) => [n, sp.get(k(n)) ?? ''])), [sp, filters, k]);
  const rawPage = Number(sp.get(k('page')));
  const page = Number.isInteger(rawPage) && rawPage >= 1 && rawPage <= MAX_PAGE ? rawPage : 1;
  const rawSize = Number(sp.get(k('pageSize')));
  const pageSize = (PAGE_SIZES as readonly number[]).includes(rawSize) ? rawSize : PAGE_SIZES[0];
  const m = /^(\w+):(asc|desc)$/.exec(sp.get(k('sort')) ?? '');
  const sort: SortState | undefined = m && sorts.includes(m[1]) ? { field: m[1], dir: m[2] as 'asc' | 'desc' } : undefined;

  const update = useCallback(
    (change: (next: URLSearchParams) => void) =>
      setSp((prev) => {
        const next = new URLSearchParams(prev);
        change(next);
        return next;
      }),
    [setSp],
  );

  return {
    values,
    sort,
    page,
    pageSize,
    setFilters: (v) =>
      update((n) => {
        for (const name of filters) {
          if (v[name]) n.set(k(name), v[name]);
          else n.delete(k(name));
        }
        n.delete(k('page'));
      }),
    setSort: (field) =>
      update((n) => {
        n.set(k('sort'), `${field}:${sort?.field === field && sort.dir === 'asc' ? 'desc' : 'asc'}`);
        n.delete(k('page'));
      }),
    setPage: (p) => update((n) => (p <= 1 ? n.delete(k('page')) : n.set(k('page'), String(p)))),
    setPageSize: (s) =>
      update((n) => {
        n.set(k('pageSize'), String(s));
        n.delete(k('page'));
      }),
  };
}

/** Filters + sort (what an export takes, contracts §Lists). */
export function exportQuery(p: Pick<ListParams, 'values' | 'sort'>): URLSearchParams {
  const q = filterQuery(p.values);
  if (p.sort) q.set('sort', `${p.sort.field}:${p.sort.dir}`);
  return q;
}

/** Filters + sort + page + pageSize (offset lists). */
export function listQuery(p: Pick<ListParams, 'values' | 'sort' | 'page' | 'pageSize'>): string {
  const q = exportQuery(p);
  q.set('page', String(p.page));
  q.set('pageSize', String(p.pageSize));
  return q.toString();
}
