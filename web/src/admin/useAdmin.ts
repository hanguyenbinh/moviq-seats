import type { TFunction } from 'i18next';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../api/client';
import { newIdempotencyKey } from '../api/idempotency';
import { requestWithRetry } from '../api/retry';
import { useAuth } from '../auth/AuthProvider';
import { formErrorText } from '../auth/form';
import { useToast } from '../components/Toast';

export const toApiError = (e: unknown): ApiError => (e instanceof ApiError ? e : new ApiError(0, 'INTERNAL'));

/** A malformed id in the URL (400 on `id`) is the same as an unknown one (contracts §Errors, R§12). */
export const isNotFound = (err: ApiError): boolean =>
  err.code === 'NOT_FOUND' || (err.code === 'VALIDATION_FAILED' && err.fields.some((f) => f.field === 'id'));

/** The message of an error for a toast or an alert (contracts §Errors: RATE_LIMITED seconds, INTERNAL request id, export hint). */
export function describeError(t: TFunction, err: ApiError): string {
  const text = formErrorText(t, err);
  if (err.code === 'INTERNAL' && err.requestId) return `${text} ${t('admin.requestId', { id: err.requestId })}`;
  if (err.code === 'EXPORT_TOO_LARGE') return `${text} ${t('admin.exportNarrow')}`;
  return text;
}

export interface Page<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}

export type Fetched<T> = { state: 'loading' } | { state: 'error'; error: ApiError } | { state: 'ready'; data: T };

/** GET `path`; a new path starts loading, `reload` fetches the same path again and keeps showing the old data meanwhile. */
export function useAdminGet<T>(path: string): Fetched<T> & { reload(): void } {
  const { api } = useAuth();
  const [res, setRes] = useState<{ path: string; value: Fetched<T> }>({ path, value: { state: 'loading' } });
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    api
      .request<T>('GET', path)
      .then((data) => alive && setRes({ path, value: { state: 'ready', data } }))
      .catch((e: unknown) => alive && setRes({ path, value: { state: 'error', error: toApiError(e) } }));
    return () => {
      alive = false;
    };
  }, [api, path, tick]);

  const reload = useCallback(() => {
    setRes((r) => (r.value.state === 'error' ? { path, value: { state: 'loading' } } : r));
    setTick((n) => n + 1);
  }, [path]);

  const value: Fetched<T> = res.path === path ? res.value : { state: 'loading' };
  return { ...value, reload };
}

export interface CursorPage<T> {
  items: T[];
  nextCursor: string | null;
}

/** A cursor list (outbox, audit): `query` holds the filters and `limit`; "load more" appends the next page. */
export function useCursorList<T>(path: string, query: string, idOf?: (row: T) => string) {
  const { api } = useAuth();
  const { t } = useTranslation();
  const toast = useToast();
  const [first, setFirst] = useState<{ key: string; value: Fetched<CursorPage<T>> }>({ key: '', value: { state: 'loading' } });
  const [more, setMore] = useState<{ key: string; items: T[]; next: string | null } | null>(null);
  const [tick, setTick] = useState(0);
  const loading = useRef(false);
  const key = `${path}?${query}`;

  useEffect(() => {
    let alive = true;
    api
      .request<CursorPage<T>>('GET', key)
      .then((data) => alive && (setFirst({ key, value: { state: 'ready', data } }), setMore(null)))
      .catch((e: unknown) => alive && setFirst({ key, value: { state: 'error', error: toApiError(e) } }));
    return () => {
      alive = false;
    };
  }, [api, key, tick]);

  const head: Fetched<CursorPage<T>> = first.key === key ? first.value : { state: 'loading' };
  const extra = more && more.key === key ? more : null;
  const nextCursor = extra ? extra.next : head.state === 'ready' ? head.data.nextCursor : null;

  const loadMore = useCallback(async () => {
    if (!nextCursor || loading.current) return;
    loading.current = true;
    const q = new URLSearchParams(query);
    q.set('cursor', nextCursor);
    try {
      const page = await api.request<CursorPage<T>>('GET', `${path}?${q}`);
      setMore((m) => {
        const have = m && m.key === key ? m.items : [];
        const seen = new Set([...(head.state === 'ready' ? head.data.items : []), ...have].map((r) => idOf?.(r)));
        const fresh = idOf ? page.items.filter((r) => !seen.has(idOf(r))) : page.items;
        return { key, items: [...have, ...fresh], next: page.nextCursor };
      });
    } catch (e) {
      toast.show({ kind: 'error', message: describeError(t, toApiError(e)) });
    } finally {
      loading.current = false;
    }
  }, [api, path, query, key, nextCursor, head, idOf, t, toast]);

  const reload = useCallback(() => {
    setFirst((f) => (f.value.state === 'error' ? { key, value: { state: 'loading' } } : f));
    setTick((n) => n + 1);
  }, [key]);

  const items = head.state === 'ready' ? [...head.data.items, ...(extra?.items ?? [])] : [];
  return { state: head.state, error: head.state === 'error' ? head.error : undefined, items, hasMore: nextCursor !== null, loadMore, reload };
}

/** Errors after which the retry must reuse the key (R§5, contracts: `UNKNOWN_OUTCOME`, `BUSY_RETRY`, `IDEMPOTENCY_IN_PROGRESS`). */
const KEEP_KEY = new Set(['UNKNOWN_OUTCOME', 'BUSY_RETRY', 'IDEMPOTENCY_IN_PROGRESS']);

/**
 * A write with an Idempotency-Key per intent (method, path, body, If-Match; R§5). The key is kept while the outcome is
 * not definite, so the same click after a lost answer is the same request; a definitive error drops that intent's key and any success drops all.
 */
export function useAdminAction() {
  const { api } = useAuth();
  const { t } = useTranslation();
  const toast = useToast();
  const keys = useRef(new Map<string, string>());

  const run = useCallback(
    async <T>(method: string, path: string, o: { body?: unknown; ifMatch?: number } = {}): Promise<T> => {
      const intent = `${method} ${path} ${JSON.stringify(o.body ?? null)} ${o.ifMatch ?? ''}`;
      const key = keys.current.get(intent) ?? newIdempotencyKey();
      keys.current.set(intent, key);
      try {
        const res = await requestWithRetry<T>(api, method, path, {
          body: o.body,
          idempotencyKey: key,
          headers: o.ifMatch === undefined ? undefined : { 'If-Match': `"${o.ifMatch}"` },
        });
        // Any success ends every kept key: a later identical intent is a new one and must not replay a stale answer (R§5).
        keys.current.clear();
        return res;
      } catch (e) {
        const err = toApiError(e);
        if (!KEEP_KEY.has(err.code)) keys.current.delete(intent);
        throw err;
      }
    },
    [api],
  );

  const success = useCallback((message: string) => toast.show({ kind: 'success', message }), [toast]);
  const fail = useCallback((e: unknown) => toast.show({ kind: 'error', message: describeError(t, toApiError(e)) }), [t, toast]);
  return { run, success, fail };
}

export interface BulkResult {
  id: string;
  ok: boolean;
  code?: string;
}

/** The toast after a bulk call: all done, or how many failed and why (each item answers like the single route, R§5). */
export function useBulkReport() {
  const { t } = useTranslation();
  const toast = useToast();
  return useCallback(
    (results: BulkResult[]) => {
      const failed = results.filter((r) => !r.ok);
      if (failed.length === 0) {
        toast.show({ kind: 'success', message: t('admin.bulk.done', { count: results.length }) });
        return;
      }
      const reasons = [...new Set(failed.map((r) => (r.code ? t(`errors.${r.code}`) : '')).filter(Boolean))].join(', ');
      toast.show({ kind: 'error', message: t('admin.bulk.partial', { ok: results.length - failed.length, failed: failed.length, reasons }) });
    },
    [t, toast],
  );
}

/** CSV export: `fetch` + blob with the token header and `lang` = the UI language (R§13), then a download. */
export function useExport() {
  const { api } = useAuth();
  const { t, i18n } = useTranslation();
  const toast = useToast();
  return useCallback(
    async (path: string, query: URLSearchParams, filename: string) => {
      const q = new URLSearchParams(query);
      q.set('lang', i18n.language === 'vi' ? 'vi' : 'en');
      try {
        const blob = await api.download(`${path}?${q}`);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        toast.show({ kind: 'success', message: t('admin.export.done') });
      } catch (e) {
        toast.show({ kind: 'error', message: describeError(t, toApiError(e)) });
      }
    },
    [api, i18n, t, toast],
  );
}

/** Up to five names for a confirm dialog, then an ellipsis. */
export const nameList = (names: string[]): string => (names.length > 5 ? `${names.slice(0, 5).join(', ')}, …` : names.join(', '));
