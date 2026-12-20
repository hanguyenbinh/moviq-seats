import { FixedClock } from '../../../test/support/fakes';
import { ReadScope, UnitOfWork } from '../../shared/application/unit-of-work';
import { EventSummary } from './event-presenter';
import { EventCachePort, EventReads, ListRow } from './event-reads';
import { ListEventsQuery } from './list-events.query';

const clock = new FixedClock();
const STARTS = '2027-01-01T10:00:00.000Z';
const idOf = (n: number) => `e${String(n).padStart(3, '0')}`;
const summaryOf = (id: string, o: Partial<EventSummary> = {}): EventSummary => ({
  id,
  title: `T ${id}`,
  startsAt: STARTS,
  capacity: 10,
  confirmedCount: 4,
  waitlistCount: 0,
  status: 'SCHEDULED',
  organizerName: 'Org',
  version: 3,
  ...o,
});
const listRows = (n: number): ListRow[] => Array.from({ length: n }, (_, i) => ({ id: idOf(i), title: `T ${idOf(i)}`, startsAt: STARTS, capacity: 10 }));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Review D2: `GET /events` loads every missing summary of the page in one DB call, not one snapshot tx per row (R§9, R§4 pools). */
describe('ListEventsQuery: batched summaries on a cold cache', () => {
  let snapshots: number;
  let uow: UnitOfWork;
  let summaries: jest.Mock;
  let single: jest.Mock;
  let rows: ListRow[];
  let missing: Set<string>;
  let reads: EventReads;

  beforeEach(() => {
    snapshots = 0;
    missing = new Set();
    rows = listRows(100);
    uow = {
      readSnapshot: async <T>(fn: (s: ReadScope) => Promise<T>) => {
        snapshots += 1;
        return fn({ kind: 'snapshot' });
      },
      read: () => ({ kind: 'read' }),
      write: jest.fn(),
    } as unknown as UnitOfWork;
    summaries = jest.fn(async (_s: ReadScope, ids: string[]) => new Map(ids.filter((id) => !missing.has(id)).map((id) => [id, summaryOf(id)])));
    single = jest.fn(async (_s: ReadScope, id: string) => (missing.has(id) ? null : summaryOf(id)));
    reads = { upcoming: async () => rows, summary: single, summaries } as unknown as EventReads;
  });

  /** A cache where `hit(id)` decides a hit; a miss calls `load` after `delay(id)` ms, like a Redis round trip. */
  const cacheOf = (hit: (id: string) => boolean = () => false, delay: (id: string) => number = () => 0): EventCachePort =>
    ({
      list: async (_k: string, load: () => Promise<unknown>) => load(),
      summary: async (id: string, load: () => Promise<EventSummary | null>) => {
        await sleep(delay(id));
        if (hit(id)) return { data: summaryOf(id, { organizerName: 'Cached' }), stale: false };
        const row = await load();
        return row ? { data: row, stale: false } : null;
      },
    }) as unknown as EventCachePort;

  const run = (cache: EventCachePort) => new ListEventsQuery(uow, reads, cache, clock).execute({ after: undefined, raw: '-' }, 100);

  it('happy: 100 misses → one summaries read for all 100 ids in one snapshot tx (plus the page snapshot); no per-row read', async () => {
    const page = await run(cacheOf());
    expect(summaries).toHaveBeenCalledTimes(1);
    expect(summaries.mock.calls[0][1]).toHaveLength(100);
    expect(single).not.toHaveBeenCalled();
    expect(snapshots).toBe(2);
    expect(page.items).toHaveLength(100);
    expect(page.items[0]).toEqual({ id: 'e000', title: 'T e000', startsAt: STARTS, capacity: 10, seatsLeft: 6, organizerName: 'Org' });
  });

  it('edge: misses arriving at different times (Redis latency) still go in one read', async () => {
    await run(cacheOf(() => false, (id) => (Number(id.slice(1)) % 7) * 5));
    expect(summaries).toHaveBeenCalledTimes(1);
    expect(summaries.mock.calls[0][1]).toHaveLength(100);
  });

  it('edge: 60 hits and 40 misses → the one read carries only the 40 missing ids; hits keep the cached value', async () => {
    const page = await run(cacheOf((id) => Number(id.slice(1)) % 5 < 3, (id) => Number(id.slice(1)) % 3));
    expect(summaries).toHaveBeenCalledTimes(1);
    expect([...summaries.mock.calls[0][1]].sort()).toEqual(rows.filter((r) => Number(r.id.slice(1)) % 5 >= 3).map((r) => r.id));
    expect(page.items.filter((i) => i.organizerName === 'Cached')).toHaveLength(60);
  });

  it('edge: every id is a hit → no DB read for summaries', async () => {
    await run(cacheOf(() => true));
    expect(summaries).not.toHaveBeenCalled();
    expect(single).not.toHaveBeenCalled();
    expect(snapshots).toBe(1);
  });

  it('negative: a missing / started / cancelled event is left out; the rest of the page is answered', async () => {
    missing = new Set(['e001']);
    summaries.mockImplementation(async (_s: ReadScope, ids: string[]) =>
      new Map(ids.filter((id) => id !== 'e001').map((id) => [id, id === 'e002' ? summaryOf(id, { status: 'CANCELLED' }) : id === 'e003' ? summaryOf(id, { startsAt: '2026-12-01T00:00:00.000Z' }) : summaryOf(id)])),
    );
    rows = listRows(5);
    const page = await run(cacheOf());
    expect(page.items.map((i) => i.id)).toEqual(['e000', 'e004']);
  });

  it('edge: an id answered by the negative cache never calls load; the other misses are not blocked', async () => {
    rows = listRows(4);
    const cache = {
      list: async (_k: string, load: () => Promise<unknown>) => load(),
      summary: async (id: string, load: () => Promise<EventSummary | null>) => {
        if (id === 'e001') return null;
        const row = await load();
        return row ? { data: row, stale: false } : null;
      },
    } as unknown as EventCachePort;
    const page = await run(cache);
    expect(page.items.map((i) => i.id)).toEqual(['e000', 'e002', 'e003']);
    expect(summaries).toHaveBeenCalledTimes(1);
    expect(summaries.mock.calls[0][1]).toEqual(['e000', 'e002', 'e003']);
  });

  it('edge: the cache calls load twice for one id (names generation changed) → the second call reuses the batch answer', async () => {
    rows = listRows(3);
    const cache = {
      list: async (_k: string, load: () => Promise<unknown>) => load(),
      summary: async (_id: string, load: () => Promise<EventSummary | null>) => {
        await load();
        const row = await load();
        return row ? { data: row, stale: false } : null;
      },
    } as unknown as EventCachePort;
    const page = await run(cache);
    expect(page.items).toHaveLength(3);
    expect(summaries).toHaveBeenCalledTimes(1);
    expect(single).not.toHaveBeenCalled();
  });

  it('edge: a load that arrives after the batch was read (stale-while-revalidate refill) reads that one id on its own', async () => {
    rows = listRows(3);
    let late: Promise<unknown> | undefined;
    const cache = {
      list: async (_k: string, load: () => Promise<unknown>) => load(),
      summary: async (id: string, load: () => Promise<EventSummary | null>) => {
        if (id === 'e000') {
          late = sleep(30).then(() => load()); // background refill, after the stale answer was returned
          return { data: summaryOf(id, { organizerName: 'Stale' }), stale: true };
        }
        const row = await load();
        return row ? { data: row, stale: false } : null;
      },
    } as unknown as EventCachePort;
    await run(cache);
    await late;
    expect(summaries).toHaveBeenCalledTimes(1);
    expect(summaries.mock.calls[0][1]).toEqual(['e001', 'e002']);
    expect(single).toHaveBeenCalledTimes(1);
    expect(single.mock.calls[0][1]).toBe('e000');
  });

  it('negative: the batched read fails → the request fails like a failed per-row read did (no silent empty page)', async () => {
    summaries.mockRejectedValueOnce(new Error('db down'));
    await expect(run(cacheOf())).rejects.toThrow('db down');
  });
});
