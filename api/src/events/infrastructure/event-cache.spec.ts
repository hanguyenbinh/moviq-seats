import { FakeCache } from '../../../test/support/fakes';
import { EventSummary } from '../application/event-presenter';
import { RedisEventCache } from './event-cache';

const row = (o: Partial<EventSummary> = {}): EventSummary => ({
  id: 'e1',
  title: 'Meetup',
  startsAt: '2027-01-01T00:00:00.000Z',
  capacity: 10,
  confirmedCount: 0,
  waitlistCount: 0,
  status: 'SCHEDULED',
  organizerName: 'Lan',
  version: 1,
  ...o,
});

/** A cache whose counters cannot be read (Redis unreachable for `get`). */
class NoCounters extends FakeCache {
  override async get(): Promise<number> {
    throw new Error('redis down');
  }
}

/** Coverage review 2026-12-19: event keys of R§9 over the cache port. */
describe('RedisEventCache', () => {
  let cache: FakeCache;
  let ec: RedisEventCache;

  beforeEach(() => {
    cache = new FakeCache();
    ec = new RedisEventCache(cache);
  });

  it('happy: summary is loaded once, stored under event:{id} with nv, and served without nv', async () => {
    const load = jest.fn(async () => row());
    expect(await ec.summary('e1', load)).toEqual({ data: row(), stale: false });
    expect(await ec.summary('e1', load)).toEqual({ data: row(), stale: false });
    expect(load).toHaveBeenCalledTimes(1);
    expect(cache.store.get('event:e1')?.data).toEqual({ ...row(), nv: 0 });
  });

  it('negative: a missing event sets event:{id}:none; the next read does not touch the DB', async () => {
    const load = jest.fn(async () => null);
    expect(await ec.summary('e9', load)).toBeNull();
    expect(cache.marks.has('event:e9:none')).toBe(true);
    expect(await ec.summary('e9', load)).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('edge: names:gen moved after caching → read from the DB (new organizer name), not the cached one', async () => {
    await ec.summary('e1', async () => row());
    await cache.incr('names:gen');
    const load = jest.fn(async () => row({ organizerName: 'Renamed' }));
    expect((await ec.summary('e1', load))?.data.organizerName).toBe('Renamed');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('edge: names:gen moved and the event is gone meanwhile → null', async () => {
    await ec.summary('e1', async () => row());
    await cache.incr('names:gen');
    expect(await ec.summary('e1', async () => null)).toBeNull();
  });

  it('edge: minVersion above the cached version → loaded again', async () => {
    await ec.summary('e1', async () => row());
    const fresh = await ec.summary('e1', async () => row({ version: 2, title: 'New' }), { minVersion: 2 });
    expect(fresh?.data).toMatchObject({ version: 2, title: 'New' });
  });

  it('happy: page key carries version, names:gen, kind and cursor; a second read is a hit', async () => {
    const load = jest.fn(async () => ({ items: [{ name: 'Ann' }], next: null }));
    await ec.page('e1', 3, 'attendees', '-:50', load);
    await ec.page('e1', 3, 'attendees', '-:50', load);
    expect(load).toHaveBeenCalledTimes(1);
    expect(cache.store.has('event:e1:v3:n0:attendees:-:50')).toBe(true);
  });

  it('happy: list key carries events:gen; a create (INCR) makes a new key', async () => {
    const load = jest.fn(async () => ({ items: [], next: null }));
    await ec.list('-:50', load);
    await cache.incr('events:gen');
    await ec.list('-:50', load);
    expect(load).toHaveBeenCalledTimes(2);
    expect([...cache.store.keys()].sort()).toEqual(['events:g0:-:50', 'events:g1:-:50']);
  });

  it('edge (fail-open): counters unreadable → pages and lists read the DB, summaries skip the names check', async () => {
    const down = new RedisEventCache(new NoCounters());
    const page = jest.fn(async () => ({ items: [{ name: 'Ann' }], next: null }));
    const list = jest.fn(async () => ({ items: [], next: null }));
    expect(await down.page('e1', 1, 'waitlist', '-:50', page)).toEqual({ items: [{ name: 'Ann' }], next: null });
    expect(await down.list('-:50', list)).toEqual({ items: [], next: null });
    expect((await down.summary('e1', async () => row()))?.data).toEqual(row());
  });

  it('edge: the port returns null for a page or list load (cache refused) → the loader result is used', async () => {
    const nullCache = new (class extends FakeCache {
      override async getOrLoad(): Promise<null> {
        return null;
      }
    })();
    const ec2 = new RedisEventCache(nullCache);
    const page = { items: [{ name: 'Ann' }], next: null };
    expect(await ec2.page('e1', 1, 'attendees', '-', async () => page)).toEqual(page);
    expect(await ec2.list('-', async () => ({ items: [], next: null }))).toEqual({ items: [], next: null });
  });
});
