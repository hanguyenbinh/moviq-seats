import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ApiError } from '../api/client';
import { useAuth } from '../auth/AuthProvider';

export interface NotificationItem {
  id: string;
  kind: string;
  messageKey: string;
  params: Record<string, unknown>;
  occurredAt: string;
  readAt: string | null;
}

interface ListBody {
  items: NotificationItem[];
  unread: number;
  nextCursor: string | null;
}

/** R§8: the web polls every 15 s with `If-None-Match`. */
export const NOTIFICATIONS_POLL_MS = 15_000;

export interface NotificationsValue {
  status: 'loading' | 'ready' | 'error';
  /** Set while `status` is `error` (first load failed). */
  error: ApiError | null;
  items: NotificationItem[];
  unread: number;
  hasMore: boolean;
  /** Next page by cursor; rejects like `api.request`. */
  loadMore(): Promise<void>;
  /** `POST /notifications/read`; `ids` absent → all. Rejects like `api.request`. */
  markRead(ids?: string[]): Promise<void>;
}

const NotificationsContext = createContext<NotificationsValue | null>(null);

interface Data {
  first: ListBody;
  /** Pages loaded with "load more" (older rows) and the cursor after them. */
  more: NotificationItem[];
  moreCursor: string | null | undefined;
}

/**
 * One poller for the bell and the page (contracts/api.md `GET /notifications`). Paused while signed out or while
 * `mustChangePassword` is true (the server answers 403 `PASSWORD_CHANGE_REQUIRED` to every other route).
 */
export function NotificationsProvider({ children }: { children: ReactNode }) {
  const { api, user } = useAuth();
  const userId = user?.id ?? null;
  const gated = user?.mustChangePassword ?? false;
  const active = userId !== null && !gated;

  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const etag = useRef<string | null>(null);
  const dataRef = useRef<Data | null>(null);
  const generation = useRef(0);
  const loadingMore = useRef(false);

  const commit = useCallback((next: Data | null) => {
    dataRef.current = next;
    setData(next);
  }, []);

  /** One poll of the first page; `force` skips `If-None-Match` (after my own write). */
  const fetchFirst = useCallback(
    async (gen: number, force = false) => {
      let seen: string | null = null;
      try {
        const body = await api.request<ListBody>('GET', '/api/notifications', {
          headers: etag.current && !force ? { 'If-None-Match': etag.current } : undefined,
          onHeaders: (h) => {
            seen = h.get('ETag');
          },
        });
        if (gen !== generation.current) return;
        etag.current = seen;
        setError(null);
        commit({ first: body, more: dataRef.current?.more ?? [], moreCursor: dataRef.current?.moreCursor });
      } catch (err) {
        if (!(err instanceof ApiError)) throw err;
        if (gen !== generation.current) return;
        // 304 keeps the data; a failing poll keeps the last good data and only a first load shows the error.
        if (err.status !== 304 && !dataRef.current) setError(err);
      }
    },
    [api, commit],
  );

  useEffect(() => {
    generation.current += 1;
    const gen = generation.current;
    etag.current = null;
    commit(null);
    setError(null);
    if (!active) return;
    void fetchFirst(gen);
    const timer = setInterval(() => void fetchFirst(gen), NOTIFICATIONS_POLL_MS);
    return () => clearInterval(timer);
  }, [active, userId, fetchFirst, commit]);

  const loadMore = useCallback(async () => {
    const cur = dataRef.current;
    if (!cur) return;
    const cursor = cur.moreCursor === undefined ? cur.first.nextCursor : cur.moreCursor;
    if (!cursor || loadingMore.current) return;
    const gen = generation.current;
    loadingMore.current = true;
    try {
      const page = await api.request<ListBody>('GET', `/api/notifications?cursor=${encodeURIComponent(cursor)}`);
      if (gen !== generation.current || !dataRef.current) return;
      const have = new Set(dataRef.current.more.map((x) => x.id));
      commit({ ...dataRef.current, more: [...dataRef.current.more, ...page.items.filter((x) => !have.has(x.id))], moreCursor: page.nextCursor });
    } finally {
      loadingMore.current = false;
    }
  }, [api, commit]);

  const markRead = useCallback(
    async (ids?: string[]) => {
      const gen = generation.current;
      await api.request('POST', '/api/notifications/read', { body: ids ? { ids } : {} });
      const cur = dataRef.current;
      if (gen !== generation.current || !cur) return;
      const now = new Date().toISOString();
      const mark = (x: NotificationItem): NotificationItem => (!x.readAt && (!ids || ids.includes(x.id)) ? { ...x, readAt: now } : x);
      commit({ ...cur, first: { ...cur.first, items: cur.first.items.map(mark) }, more: cur.more.map(mark) });
      await fetchFirst(gen, true);
    },
    [api, commit, fetchFirst],
  );

  const value = useMemo<NotificationsValue>(() => {
    const first = data?.first.items ?? [];
    const seen = new Set(first.map((x) => x.id));
    const items = data ? [...first, ...data.more.filter((x) => !seen.has(x.id))] : [];
    const cursor = data ? (data.moreCursor === undefined ? data.first.nextCursor : data.moreCursor) : null;
    return {
      status: data ? 'ready' : error ? 'error' : 'loading',
      error,
      items,
      unread: data?.first.unread ?? 0,
      hasMore: cursor !== null,
      loadMore,
      markRead,
    };
  }, [data, error, loadMore, markRead]);

  return <NotificationsContext.Provider value={value}>{children}</NotificationsContext.Provider>;
}

export function useNotifications(): NotificationsValue {
  const ctx = useContext(NotificationsContext);
  if (!ctx) throw new Error('useNotifications must be used inside NotificationsProvider');
  return ctx;
}
