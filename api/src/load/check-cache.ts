import 'reflect-metadata';
import { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import Redis from 'ioredis';
import { loadConfig } from '../config';
import { EventEntity } from '../events/infrastructure/persistence/event.entity';
import { RegistrationEntity } from '../events/infrastructure/persistence/registration.entity';
import { UserEntity } from '../identity/infrastructure/persistence/user.entity';
import { parseEnvelope } from '../shared/infrastructure/cache/envelope';
import { EPOCH_KEY, KEY_PREFIX } from '../shared/infrastructure/cache/redis.client';
import { ormOptions } from '../shared/infrastructure/db/mikro-orm.config';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const EVENT_KEY = new RegExp(`^event:(${UUID})$`);
const NONE_KEY = new RegExp(`^event:(${UUID}):none$`);
const PAGE_KEY = new RegExp(`^event:(${UUID}):v(\\d+):n(\\d+):(attendees|waitlist):(.*)$`);
const LIST_KEY = /^events:g(\d+):(.*)$/;
const AUTH_KEY = new RegExp(`^user:(${UUID}):auth$`);

/** The part of a cached envelope this check reads; each entry kind has its own `data` shape (see event-cache.ts). */
interface Cached {
  title: string;
  startsAt: string;
  capacity: number;
  confirmedCount: number;
  waitlistCount: number;
  status: string;
  organizerName: string;
  nv: number;
  items: { name: string | null }[];
  next: unknown;
  role: string;
  tokenVersion: number;
  mustChangePassword: boolean;
}

interface Servable {
  data: Cached;
  v: number;
}

async function scan(redis: Redis, pattern: string): Promise<string[]> {
  const keys: string[] = [];
  let cursor = '0';
  do {
    const [next, batch] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 500);
    cursor = next;
    keys.push(...batch);
  } while (cursor !== '0');
  return [...new Set(keys)];
}

/**
 * R§18 `check-cache`: every cache entry a reader could serve right now is compared with the DB, read through MikroORM
 * entities and plain Redis reads (R§20; user decision 2026-12-20 "TS through ORM"). An entry is servable when it
 * belongs to the current epoch and `floor <= v` (the read path of `RedisCache.getOrLoad`); entries below the floor, of
 * an older epoch, or under an old names / events generation are misses and are not compared. Returns one line per
 * mismatch, `<check>: <ids>`; an empty list means the cache holds nothing wrong. Run after the outbox has drained.
 */
export async function checkCache(root: EntityManager, redis: Redis): Promise<string[]> {
  const em = root.fork(); // own identity map: never compare against rows another fork loaded earlier
  const out: string[] = [];
  const counter = async (name: string) => Number((await redis.get(KEY_PREFIX + name)) ?? 0);
  const epoch = Number((await redis.get(EPOCH_KEY)) ?? 0);
  const namesGen = await counter('names:gen');
  const eventsGen = await counter('events:gen');

  const servable = async (key: string): Promise<Servable | null> => {
    const env = parseEnvelope<Cached>(await redis.get(KEY_PREFIX + key));
    if (!env || env.e !== epoch || env.v === undefined || env.data === undefined || env.v < env.floor) return null;
    return { v: env.v, data: env.data };
  };
  const keysOf = async (pattern: string) => (await scan(redis, KEY_PREFIX + pattern)).map((k) => k.slice(KEY_PREFIX.length)).sort();

  const events = new Map((await em.find(EventEntity, {})).map((e) => [e.id, e]));
  const users = new Map((await em.find(UserEntity, {})).map((u) => [u.id, u]));

  for (const key of await keysOf('event:*')) {
    let m: RegExpExecArray | null;
    if ((m = NONE_KEY.exec(key))) {
      if (events.has(m[1])) out.push(`none-marker: ${m[1]} the event exists`);
    } else if ((m = EVENT_KEY.exec(key))) {
      const entry = await servable(key);
      if (!entry) continue;
      const e = events.get(m[1]);
      if (!e) {
        out.push(`event-entry: ${m[1]} the event is gone`);
        continue;
      }
      const d = entry.data;
      const diffs: [string, unknown, unknown][] = [
        ['version', entry.v, e.version],
        ['title', d.title, e.title],
        ['startsAt', d.startsAt, e.startsAt.toISOString()],
        ['capacity', d.capacity, e.capacity],
        ['confirmedCount', d.confirmedCount, e.confirmedCount],
        ['waitlistCount', d.waitlistCount, e.waitlistCount],
        ['status', d.status, e.status],
      ];
      // The name belongs to the entry only for the names generation it was filled under (a newer one is a DB read).
      if (d.nv === namesGen) diffs.push(['organizerName', d.organizerName, users.get(e.createdBy)?.name ?? '']);
      for (const [field, cached, db] of diffs) {
        if (cached !== db) out.push(`event-entry: ${m[1]} ${field} cached ${JSON.stringify(cached)} db ${JSON.stringify(db)}`);
      }
    } else if ((m = PAGE_KEY.exec(key))) {
      const [, id, version, ng, kind, suffix] = m;
      const e = events.get(id);
      // A page key carries the event version and names generation it was built for; readers ask for the current pair only.
      if (!e || e.version !== Number(version) || Number(ng) !== namesGen) continue;
      const entry = await servable(key);
      const cut = /^(.*):(\d+)$/.exec(suffix);
      if (!entry || !cut) continue;
      const after = cut[1] === '-' ? undefined : (JSON.parse(Buffer.from(cut[1], 'base64url').toString('utf8')) as { at?: string; id?: string; seq?: number });
      const limit = Number(cut[2]);
      const nameOf = (userId: string) => users.get(userId)?.name ?? '';
      const rows = await em.find(RegistrationEntity, { eventId: id, status: kind === 'attendees' ? 'CONFIRMED' : 'WAITLISTED' });
      // The same page the query builds (list-attendees / list-waitlist): order, cursor, limit + 1 to find `next`.
      let expected: { items: unknown[]; next: unknown };
      if (kind === 'attendees') {
        const sorted = rows
          .filter((r) => !after || r.confirmedAt! > new Date(after.at!) || (r.confirmedAt!.getTime() === new Date(after.at!).getTime() && r.id > after.id!))
          .sort((x, y) => x.confirmedAt!.getTime() - y.confirmedAt!.getTime() || (x.id < y.id ? -1 : 1));
        const items = sorted.slice(0, limit);
        const last = items[items.length - 1];
        expected = {
          items: items.map((r) => ({ name: nameOf(r.userId) })),
          next: sorted.length > limit && last ? { at: last.confirmedAt!.toISOString(), id: last.id } : null,
        };
      } else {
        const sorted = rows.filter((r) => after?.seq === undefined || r.seq > after.seq).sort((x, y) => x.seq - y.seq);
        const items = sorted.slice(0, limit);
        const base = items.length ? rows.filter((r) => r.seq < items[0].seq).length : 0;
        const last = items[items.length - 1];
        expected = {
          items: items.map((r, i) => ({ name: nameOf(r.userId), position: base + i + 1 })),
          next: sorted.length > limit && last ? { seq: last.seq } : null,
        };
      }
      const cached = {
        items: entry.data.items.map((i) => ({ ...i, name: i.name ?? '' })),
        next: entry.data.next ?? null,
      };
      if (JSON.stringify(cached) !== JSON.stringify(expected)) {
        out.push(`page-entry: ${id} ${kind} ${suffix} cached ${JSON.stringify(cached)} db ${JSON.stringify(expected)}`);
      }
    }
  }

  for (const key of await keysOf('events:g*')) {
    const m = LIST_KEY.exec(key);
    if (!m || Number(m[1]) !== eventsGen) continue;
    const entry = await servable(key);
    if (!entry) continue;
    for (const item of entry.data.items as unknown as { id: string; title: string; startsAt: string; capacity: number }[]) {
      const e = events.get(item.id);
      if (!e || e.status !== 'SCHEDULED') out.push(`list-entry: ${key} ${item.id} not a scheduled event`);
      else if (item.title !== e.title || item.startsAt !== e.startsAt.toISOString() || item.capacity !== e.capacity) {
        out.push(`list-entry: ${key} ${item.id} fields`);
      }
    }
  }

  for (const key of await keysOf('user:*:auth')) {
    const m = AUTH_KEY.exec(key);
    const entry = m ? await servable(key) : null;
    if (!m || !entry) continue;
    const u = users.get(m[1]);
    const d = entry.data;
    if (!u || d.status !== u.status || d.role !== u.role || d.tokenVersion !== u.tokenVersion || d.mustChangePassword !== u.mustChangePassword) {
      out.push(`auth-entry: ${m[1]}`);
    }
  }
  return out;
}

if (require.main === module) {
  (async () => {
    const config = loadConfig(process.env);
    const orm = await MikroORM.init(ormOptions(config.databaseUrl));
    const redis = new Redis(config.redisUrl, { maxRetriesPerRequest: 1 });
    try {
      const found = await checkCache(orm.em, redis);
      found.forEach((v) => console.log(v));
      console.log(`${found.length} mismatches`);
      process.exitCode = found.length ? 1 : 0;
    } finally {
      redis.disconnect();
      await orm.close(true);
    }
  })().catch((e: unknown) => {
    console.error(e);
    process.exit(1);
  });
}
