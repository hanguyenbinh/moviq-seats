import { CachePort } from '../../shared/application/cache';
import { EventSummary } from '../application/event-presenter';
import { EventCachePort, ListRow, Page } from '../application/event-reads';

const SUMMARY_TTL_MS = 60_000;
const NONE_TTL_MS = 10_000;
const PAGE_TTL_MS = 10_000;
const LIST_TTL_MS = 30_000;

type StoredSummary = EventSummary & { nv: number };

/**
 * Event keys of R§9 over the shared cache-aside port: `event:{id}` (60 s, with `nv`), `event:{id}:none` (10 s),
 * `event:{id}:v{v}:n{ng}:{kind}:{cursor}` (10 s), `events:g{gen}:{cursor}` (30 s).
 */
export class RedisEventCache implements EventCachePort {
  constructor(private readonly cache: CachePort) {}

  /** Generations are read fail-open: when Redis is unreachable the cache reads go to the DB anyway. */
  private generation(name: 'names:gen' | 'events:gen'): Promise<number | null> {
    return this.cache.get(name).catch(() => null);
  }

  async summary(
    id: string,
    load: () => Promise<EventSummary | null>,
    opts: { minVersion?: number } = {},
  ): Promise<{ data: EventSummary; stale: boolean } | null> {
    const ng = await this.generation('names:gen');
    const noneKey = `event:${id}:none`;
    const entry = await this.cache.getOrLoad<StoredSummary>(
      `event:${id}`,
      SUMMARY_TTL_MS,
      async () => {
        if (await this.cache.exists(noneKey)) return null;
        const row = await load();
        if (!row) {
          // Event ids are server-made uuidv7, so a missing id stays missing: safe to remember for 10 s.
          await this.cache.mark(noneKey, NONE_TTL_MS);
          return null;
        }
        return { v: row.version, data: { ...row, nv: ng ?? -1 } };
      },
      opts,
    );
    if (!entry) return null;
    if (ng !== null && entry.data.nv !== ng) {
      // A rename or delete changed names (names:gen): a miss. The refill script keeps an entry of the same version,
      // so this read goes to the DB until the entry expires (≤ 60 s) — never an old name.
      const row = await load();
      return row ? { data: row, stale: false } : null;
    }
    const { nv: _nv, ...data } = entry.data;
    return { data, stale: entry.stale };
  }

  async page<T, K>(
    id: string,
    version: number,
    kind: 'attendees' | 'waitlist',
    cursorKey: string,
    load: () => Promise<Page<T, K>>,
  ): Promise<Page<T, K>> {
    const ng = await this.generation('names:gen');
    if (ng === null) return load();
    const entry = await this.cache.getOrLoad(`event:${id}:v${version}:n${ng}:${kind}:${cursorKey}`, PAGE_TTL_MS, async () => ({
      v: version,
      data: await load(),
    }));
    return entry ? entry.data : load();
  }

  async list<K>(cursorKey: string, load: () => Promise<Page<ListRow, K>>): Promise<Page<ListRow, K>> {
    const gen = await this.generation('events:gen');
    if (gen === null) return load();
    const entry = await this.cache.getOrLoad(`events:g${gen}:${cursorKey}`, LIST_TTL_MS, async () => ({ v: gen, data: await load() }));
    return entry ? entry.data : load();
  }
}
