import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../auth/AuthProvider';
import { ApiError } from './client';

export interface PublicEvent {
  id: string;
  title: string;
  startsAt: string;
  capacity: number;
  seatsLeft: number;
  confirmedCount: number;
  waitlistCount: number;
  status: 'SCHEDULED' | 'CANCELLED';
  started: boolean;
  organizerName: string;
  version: number;
}

export type MyStatus = { status: null } | { status: 'CONFIRMED' } | { status: 'WAITLISTED'; position: number };

export interface EventListItem {
  id: string;
  title: string;
  startsAt: string;
  capacity: number;
  seatsLeft: number;
  organizerName: string;
}

interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

/** R§14: the event page polls every 5 s. */
export const POLL_MS = 5000;

/** The server's ETag for an event body (contracts/api.md): `"<version>-<open|started>"`. */
export const etagOf = (e: Pick<PublicEvent, 'version' | 'started'>): string => `"${e.version}-${e.started ? 'started' : 'open'}"`;

/** NOT_FOUND, or a malformed id (VALIDATION_FAILED on `id`), shows the not-found page (R§14). */
const isNotFound = (err: ApiError): boolean =>
  err.code === 'NOT_FOUND' || (err.code === 'VALIDATION_FAILED' && err.fields.some((f) => f.field === 'id'));

export type Load<T> =
  | { state: 'loading' }
  | { state: 'notFound' }
  | { state: 'error'; error: ApiError }
  | ({ state: 'ready' } & T);

interface EventPageData {
  event: PublicEvent;
  mine: MyStatus | null;
  attendees: Page<{ name: string | null; deleted?: true }>;
  waitlist: Page<{ name: string | null; deleted?: true; position: number }>;
}

type AttendeeRow = { name: string | null; deleted?: true };
type WaitlistRow = { name: string | null; deleted?: true; position: number };
export type MoreList = 'attendees' | 'waitlist';

interface Extra<T> {
  items: T[];
  /** `undefined` until a "load more" ran: the cursor then comes from the polled first page. */
  cursor: string | null | undefined;
}
const NO_EXTRA = { attendees: { items: [], cursor: undefined }, waitlist: { items: [], cursor: undefined } } as {
  attendees: Extra<AttendeeRow>;
  waitlist: Extra<WaitlistRow>;
};

/**
 * GET /events/:id (+ /me when signed in, + first attendee and waitlist pages); polls with If-None-Match.
 * `refresh(minVersion)` reloads at once after my own write; with `minVersion` the server never answers older data (R§9).
 * `loadMore(list)` appends the next page of a list by cursor (one request at a time per list); the poll only refreshes the first page.
 */
export function useEventPage(id: string): Load<EventPageData> & {
  refresh: (minVersion?: number) => void;
  loadMore: (list: MoreList) => void;
  moreBusy: Record<MoreList, boolean>;
  moreError: Record<MoreList, ApiError | null>;
} {
  const { api, user } = useAuth();
  const eid = encodeURIComponent(id);
  const [load, setLoad] = useState<Load<EventPageData>>({ state: 'loading' });
  const current = useRef<EventPageData | null>(null);
  const [extra, setExtra] = useState(NO_EXTRA);
  const extraRef = useRef(NO_EXTRA);
  const inFlight = useRef<Record<MoreList, boolean>>({ attendees: false, waitlist: false });
  const [moreBusy, setMoreBusy] = useState<Record<MoreList, boolean>>({ attendees: false, waitlist: false });
  const [moreError, setMoreError] = useState<Record<MoreList, ApiError | null>>({ attendees: null, waitlist: null });

  const fetchAll = useCallback(async (minVersion?: number) => {
    const prev = current.current;
    let event: PublicEvent;
    try {
      event =
        minVersion === undefined
          ? await api.request<PublicEvent>('GET', `/api/events/${eid}`, prev ? { headers: { 'If-None-Match': etagOf(prev.event) } } : {})
          : await api.request<PublicEvent>('GET', `/api/events/${eid}?minVersion=${minVersion}`);
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      if (err.status === 304 && prev) {
        // Unchanged event; my status is per user and not part of the public tag.
        if (user) {
          const mine = await api.request<MyStatus>('GET', `/api/events/${eid}/me`).catch(() => prev.mine);
          if (JSON.stringify(mine) !== JSON.stringify(prev.mine)) {
            current.current = { ...prev, mine };
            setLoad({ state: 'ready', ...current.current });
          }
        }
        return;
      }
      if (prev) return; // keep showing the last good data while polling
      setLoad(isNotFound(err) ? { state: 'notFound' } : { state: 'error', error: err });
      return;
    }
    const [mine, attendees, waitlist] = await Promise.all([
      user ? api.request<MyStatus>('GET', `/api/events/${eid}/me`).catch(() => null) : Promise.resolve(null),
      api.request<Page<{ name: string | null; deleted?: true }>>('GET', `/api/events/${eid}/attendees`).catch(() => ({ items: [], nextCursor: null })),
      api
        .request<Page<{ name: string | null; deleted?: true; position: number }>>('GET', `/api/events/${eid}/waitlist`)
        .catch(() => ({ items: [], nextCursor: null })),
    ]);
    current.current = { event, mine, attendees, waitlist };
    setLoad({ state: 'ready', ...current.current });
  }, [api, eid, user]);

  useEffect(() => {
    current.current = null;
    extraRef.current = NO_EXTRA;
    setExtra(NO_EXTRA);
    setMoreError({ attendees: null, waitlist: null });
    setLoad({ state: 'loading' });
    let alive = true;
    const run = () => {
      if (alive) void fetchAll();
    };
    run();
    const timer = setInterval(run, POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [fetchAll]);

  const refresh = useCallback((minVersion?: number) => void fetchAll(minVersion), [fetchAll]);

  const loadMore = useCallback(
    (list: MoreList) => {
      const first = current.current?.[list];
      if (!first || inFlight.current[list]) return;
      const cursor = extraRef.current[list].cursor === undefined ? first.nextCursor : extraRef.current[list].cursor;
      if (!cursor) return;
      inFlight.current[list] = true;
      setMoreBusy((b) => ({ ...b, [list]: true }));
      setMoreError((e) => ({ ...e, [list]: null }));
      api
        .request<Page<AttendeeRow & Partial<WaitlistRow>>>('GET', `/api/events/${eid}/${list}?cursor=${encodeURIComponent(cursor)}`)
        .then((page) => {
          const prev = extraRef.current;
          const next = { ...prev, [list]: { items: [...prev[list].items, ...page.items], cursor: page.nextCursor } } as typeof prev;
          extraRef.current = next;
          setExtra(next);
        })
        .catch((err: unknown) => {
          if (!(err instanceof ApiError)) throw err;
          setMoreError((e) => ({ ...e, [list]: err }));
        })
        .finally(() => {
          inFlight.current[list] = false;
          setMoreBusy((b) => ({ ...b, [list]: false }));
        });
    },
    [api, eid],
  );

  const merged = useMemo<Load<EventPageData>>(() => {
    if (load.state !== 'ready') return load;
    const waitSeen = new Set(load.waitlist.items.map((w) => w.position));
    return {
      ...load,
      attendees: {
        items: [...load.attendees.items, ...extra.attendees.items],
        nextCursor: extra.attendees.cursor === undefined ? load.attendees.nextCursor : extra.attendees.cursor,
      },
      waitlist: {
        items: [...load.waitlist.items, ...extra.waitlist.items.filter((w) => !waitSeen.has(w.position))],
        nextCursor: extra.waitlist.cursor === undefined ? load.waitlist.nextCursor : extra.waitlist.cursor,
      },
    };
  }, [load, extra]);

  return { ...merged, refresh, loadMore, moreBusy, moreError };
}

/** GET /events with "load more" by cursor: one request at a time, rows de-duplicated by id, a failure keeps the rows. */
export function useEventList(): Load<{ items: EventListItem[]; hasMore: boolean }> & { loadMore: () => void; moreError: ApiError | null; moreBusy: boolean } {
  const { api } = useAuth();
  const [load, setLoad] = useState<Load<{ items: EventListItem[]; hasMore: boolean }>>({ state: 'loading' });
  const [moreError, setMoreError] = useState<ApiError | null>(null);
  const [moreBusy, setMoreBusy] = useState(false);
  const cursor = useRef<string | null>(null);
  const inFlight = useRef(false);

  const fetchPage = useCallback(
    async (more: boolean) => {
      if (more) {
        if (inFlight.current || !cursor.current) return;
        inFlight.current = true;
        setMoreBusy(true);
        setMoreError(null);
      }
      try {
        const path = more && cursor.current ? `/api/events?cursor=${encodeURIComponent(cursor.current)}` : '/api/events';
        const page = await api.request<Page<EventListItem>>('GET', path);
        cursor.current = page.nextCursor;
        setLoad((prev) => {
          if (!more || prev.state !== 'ready') return { state: 'ready', items: page.items, hasMore: page.nextCursor !== null };
          const seen = new Set(prev.items.map((e) => e.id));
          return { state: 'ready', items: [...prev.items, ...page.items.filter((e) => !seen.has(e.id))], hasMore: page.nextCursor !== null };
        });
      } catch (err) {
        if (!(err instanceof ApiError)) throw err;
        if (more) setMoreError(err);
        else setLoad({ state: 'error', error: err });
      } finally {
        if (more) {
          inFlight.current = false;
          setMoreBusy(false);
        }
      }
    },
    [api],
  );

  useEffect(() => {
    void fetchPage(false);
  }, [fetchPage]);

  return { ...load, loadMore: () => void fetchPage(true), moreError, moreBusy };
}
