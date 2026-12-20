import { v7 as uuidv7 } from 'uuid';
import { EventEntity } from '../../src/events/infrastructure/persistence/event.entity';
import { checkCache } from '../../src/load/check-cache';
import { RelayHandle } from '../../src/worker/runtime';
import { signToken } from '../support/auth';
import { createTestApp, ik, TestApp } from '../support/create-test-app';
import { resetDb, testEm } from '../support/db';
import { addRegistration, insertEvent, insertUser, TestUser } from '../support/factories';
import { flush, pause, testRedis } from '../support/redis';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PREFIX = 'seats:v1:';
const FRESH_MS = 5000;

/**
 * T126: after any write every reader sees the new data within 5 s; Redis down or back, or a lost after-commit
 * raise_floor, still ends correct (US9; R§9; spec US9). Reads go through the real HTTP routes; the outbox relay is
 * started per case and always stopped in `finally`.
 */
describe('freshness (US9, R§9)', () => {
  let t: TestApp;
  let admin: TestUser;
  let organizer: TestUser;

  const bearer = (u: TestUser) => `Bearer ${signToken(u)}`;
  const get = (path: string, as?: TestUser) => {
    const r = t.http().get(`/api${path}`);
    return as ? r.set('Authorization', bearer(as)) : r;
  };
  const send = (method: 'post' | 'patch' | 'delete', path: string, o: { as: TestUser; body?: object; ifMatch?: string }) => {
    let req = t.http()[method](`/api${path}`).set('Authorization', bearer(o.as)).set('Idempotency-Key', ik());
    if (o.ifMatch !== undefined) req = req.set('If-Match', o.ifMatch);
    return o.body === undefined ? req : req.send(o.body);
  };
  const signUp = (eventId: string, u: TestUser) => send('post', `/events/${eventId}/registrations`, { as: u });
  const names = (res: { body: { items: { name: string }[] } }) => res.body.items.map((i) => i.name);

  /** Polls `read` until `ok` holds; fails when it takes 5 s or more. */
  const within5s = async <T>(read: () => Promise<T>, ok: (v: T) => boolean): Promise<T> => {
    const started = Date.now();
    let last: T;
    for (;;) {
      last = await read();
      if (ok(last)) return last;
      if (Date.now() - started >= FRESH_MS) throw new Error(`not fresh after ${FRESH_MS} ms; last read: ${JSON.stringify(last)}`);
      await sleep(25);
    }
  };
  const withRelay = async (fn: () => Promise<void>): Promise<void> => {
    const relay: RelayHandle = t.startRelay(`relay-${uuidv7()}`);
    try {
      await fn();
    } finally {
      await relay.stop();
    }
  };
  /** After Redis trouble the app's breaker may be open (reads then go to the DB and refill nothing): wait until it is closed. */
  const cacheReady = async (): Promise<void> => {
    const probe = `probe:${uuidv7()}`;
    const started = Date.now();
    for (;;) {
      await t.cache.getOrLoad(probe, 60000, async () => ({ v: 1, data: {} }));
      if ((await testRedis().exists(PREFIX + probe)) === 1) return;
      if (Date.now() - started > 8000) throw new Error('the cache breaker did not close within 8 s');
      await sleep(100);
    }
  };
  const eventRow = async (id: string) => (await testEm()).findOneOrFail(EventEntity, id, { refresh: true });
  const newEvent = (o: { capacity?: number; title?: string } = {}) => insertEvent({ createdBy: organizer.id, ...o });

  beforeAll(async () => {
    t = await createTestApp({ auth: 'jwt', relay: false, scheduler: false });
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    t.hooks.reset();
    await resetDb();
    await cacheReady();
    await flush();
    admin = await insertUser({ role: 'ADMIN', name: 'Root' });
    organizer = await insertUser({ name: 'Org One' });
  });

  describe('every write is visible within 5 s', () => {
    it('sign-up: summary, attendees page and list show the new registration', async () => {
      await withRelay(async () => {
        const { id } = await newEvent({ capacity: 5 });
        const ann = await insertUser({ name: 'Ann' });
        expect((await get(`/events/${id}`)).body).toMatchObject({ confirmedCount: 0, seatsLeft: 5, version: 1 });
        expect((await get(`/events/${id}/attendees`)).body.items).toEqual([]);
        expect((await signUp(id, ann)).status).toBe(201);
        const page = await within5s(() => get(`/events/${id}`), (r) => r.body.confirmedCount === 1);
        expect(page.body).toMatchObject({ seatsLeft: 4, version: 2 });
        expect(names(await within5s(() => get(`/events/${id}/attendees`), (r) => r.body.items.length === 1))).toEqual(['Ann']);
      });
    });

    it('cancel: the seat is freed, the waitlisted user is promoted, both pages follow', async () => {
      await withRelay(async () => {
        const { id } = await newEvent({ capacity: 1 });
        const ann = await insertUser({ name: 'Ann' });
        const ben = await insertUser({ name: 'Ben' });
        await addRegistration(id, ann.id, 'CONFIRMED');
        await addRegistration(id, ben.id, 'WAITLISTED');
        expect(names(await get(`/events/${id}/attendees`))).toEqual(['Ann']);
        expect(names(await get(`/events/${id}/waitlist`))).toEqual(['Ben']);
        expect((await get(`/events/${id}`)).body).toMatchObject({ confirmedCount: 1, waitlistCount: 1 });
        const res = await send('delete', `/events/${id}/registrations/me`, { as: ann });
        expect(res.status).toBe(200);
        await within5s(() => get(`/events/${id}`), (r) => r.body.confirmedCount === 1 && r.body.waitlistCount === 0);
        expect(names(await within5s(() => get(`/events/${id}/attendees`), (r) => names(r)[0] === 'Ben'))).toEqual(['Ben']);
        expect(names(await within5s(() => get(`/events/${id}/waitlist`), (r) => r.body.items.length === 0))).toEqual([]);
      });
    });

    it('admin edit: the new title shows in the summary and in the event list', async () => {
      await withRelay(async () => {
        const { id } = await newEvent({ title: 'Old title' });
        expect((await get(`/events/${id}`)).body.title).toBe('Old title');
        expect((await get('/events')).body.items.map((i: { title: string }) => i.title)).toEqual(['Old title']);
        const res = await send('patch', `/admin/events/${id}`, { as: admin, body: { title: 'New title', capacity: 12 }, ifMatch: '"1"' });
        expect(res.status).toBe(200);
        const one = await within5s(() => get(`/events/${id}`), (r) => r.body.title === 'New title');
        expect(one.body).toMatchObject({ capacity: 12, version: 2 });
        await within5s(() => get('/events'), (r) => r.body.items[0]?.title === 'New title');
      });
    });

    it('admin cancel: the summary shows CANCELLED and the list drops the event', async () => {
      await withRelay(async () => {
        const { id } = await newEvent();
        expect((await get(`/events/${id}`)).body.status).toBe('SCHEDULED');
        expect((await get('/events')).body.items).toHaveLength(1);
        expect((await send('post', `/admin/events/${id}/cancel`, { as: admin })).status).toBe(200);
        await within5s(() => get(`/events/${id}`), (r) => r.body.status === 'CANCELLED');
        await within5s(() => get('/events'), (r) => r.body.items.length === 0);
      });
    });

    it('user rename: the organizer name and the attendee names change on every page', async () => {
      await withRelay(async () => {
        const { id } = await newEvent({ capacity: 3 });
        const ann = await insertUser({ name: 'Ann' });
        await addRegistration(id, ann.id, 'CONFIRMED');
        expect((await get(`/events/${id}`)).body.organizerName).toBe('Org One');
        expect(names(await get(`/events/${id}/attendees`))).toEqual(['Ann']);
        expect((await send('patch', `/admin/users/${ann.id}`, { as: admin, body: { name: 'Anna' }, ifMatch: '"1"' })).status).toBe(200);
        expect((await send('patch', `/admin/users/${organizer.id}`, { as: admin, body: { name: 'Org Two' }, ifMatch: '"1"' })).status).toBe(200);
        await within5s(() => get(`/events/${id}/attendees`), (r) => names(r)[0] === 'Anna');
        await within5s(() => get(`/events/${id}`), (r) => r.body.organizerName === 'Org Two');
      });
    });

    it('user delete: the deleted user leaves the attendees page and the seat is freed', async () => {
      await withRelay(async () => {
        const { id } = await newEvent({ capacity: 3 });
        const ann = await insertUser({ name: 'Ann' });
        const ben = await insertUser({ name: 'Ben' });
        await addRegistration(id, ann.id, 'CONFIRMED');
        await addRegistration(id, ben.id, 'CONFIRMED');
        expect(names(await get(`/events/${id}/attendees`))).toEqual(['Ann', 'Ben']);
        expect((await send('delete', `/admin/users/${ann.id}`, { as: admin })).status).toBe(202);
        await within5s(() => get(`/events/${id}/attendees`), (r) => names(r).length === 1);
        expect(names(await get(`/events/${id}/attendees`))).toEqual(['Ben']);
        await within5s(() => get(`/events/${id}`), (r) => r.body.confirmedCount === 1);
        // the deleted user's own old token is refused at once (auth state is never served stale)
        expect((await get('/me', ann)).status).toBe(401);
      });
    });
  });

  describe('Redis trouble', () => {
    it('Redis paused during the write: the old entry is not served after resume (epoch)', async () => {
      const { id } = await newEvent({ capacity: 5 });
      const ann = await insertUser({ name: 'Ann' });
      expect((await get(`/events/${id}`)).body.confirmedCount).toBe(0);
      const before = Number((await testRedis().get(`${PREFIX}epoch`)) ?? 0);
      await pause(800); // raise_floor and DEL both time out (50 ms) → the cache marks itself dirty
      const res = await signUp(id, ann);
      expect(res.status).toBe(201);
      await sleep(900); // the pause has ended
      // the first read after resume must not serve the old v1 entry: the epoch moved (or the breaker sends it to the DB)
      expect((await get(`/events/${id}`)).body).toMatchObject({ confirmedCount: 1, version: 2 });
      expect((await get(`/events/${id}/attendees`)).body.items).toHaveLength(1);
      await sleep(5200); // the breaker (if it opened) half-opens after 5 s; its first success bumps the epoch
      expect((await get(`/events/${id}`)).body).toMatchObject({ confirmedCount: 1, version: 2 });
      expect(Number((await testRedis().get(`${PREFIX}epoch`)) ?? 0)).toBeGreaterThan(before);
    }, 20000);

    it('admin reset while Redis is down: after recovery the old token gets 401', async () => {
      const u = await insertUser({ name: 'Lan' });
      expect((await get('/me', u)).status).toBe(200); // caches user:{id}:auth with the old tokenVersion
      const before = Number((await testRedis().get(`${PREFIX}epoch`)) ?? 0);
      const ended = new Promise<void>((r) => t.redis.once('end', () => r()));
      t.redis.disconnect();
      if (t.redis.status !== 'end') await ended;
      try {
        const res = await send('post', `/admin/users/${u.id}/reset-password`, { as: admin, body: { temporaryPassword: 'temp-pass-9' } });
        expect(res.status).toBe(204);
      } finally {
        if (t.redis.status === 'end') await t.redis.connect();
      }
      await within5s(async () => Number((await testRedis().get(`${PREFIX}epoch`)) ?? 0), (e) => e > before);
      expect((await get('/me', u)).status).toBe(401);
    }, 20000);

    it('lost after-commit raise_floor: the old entry is served until the outbox repairs it', async () => {
      const { id } = await newEvent({ capacity: 5 });
      const ann = await insertUser({ name: 'Ann' });
      expect((await get(`/events/${id}`)).body.confirmedCount).toBe(0);
      const lose = jest.spyOn(t.cache, 'raiseFloor').mockResolvedValue(undefined);
      try {
        expect((await signUp(id, ann)).status).toBe(201);
        expect(lose).toHaveBeenCalledWith(`event:${id}`, 2);
      } finally {
        lose.mockRestore();
      }
      expect((await eventRow(id)).confirmedCount).toBe(1);
      // precondition: with the floor lost and no relay, the cache still holds version 1 (this is the hole)
      expect((await get(`/events/${id}`)).body.confirmedCount).toBe(0);
      await withRelay(async () => {
        await within5s(() => get(`/events/${id}`), (r) => r.body.confirmedCount === 1);
        await t.drain();
      });
    });
  });

  describe('check-cache (R§18)', () => {
    it('reports 0 mismatches after the outbox drains', async () => {
      await withRelay(async () => {
        const { id } = await newEvent({ capacity: 1 });
        const other = await newEvent({ capacity: 3 });
        const ann = await insertUser({ name: 'Ann' });
        const ben = await insertUser({ name: 'Ben' });
        const warm = async () => {
          for (const e of [id, other.id]) {
            await get(`/events/${e}`);
            await get(`/events/${e}/attendees`);
            await get(`/events/${e}/waitlist`);
          }
          await get('/events');
          await get('/me', ann);
        };
        await warm();
        expect((await signUp(id, ann)).status).toBe(201);
        expect((await signUp(id, ben)).status).toBe(201);
        await warm();
        expect((await send('patch', `/admin/events/${other.id}`, { as: admin, body: { title: 'Renamed' }, ifMatch: '"1"' })).status).toBe(200);
        expect((await send('patch', `/admin/users/${ann.id}`, { as: admin, body: { name: 'Anna' }, ifMatch: '"1"' })).status).toBe(200);
        await t.drain();
        await warm();
        expect(await checkCache(await testEm(), testRedis())).toEqual([]);
        const keys = await testRedis().keys(`${PREFIX}event*`);
        expect(keys.length).toBeGreaterThanOrEqual(6); // the check had real entries to compare
      });
    });

    it('reports a servable entry that differs from the DB, and a "none" marker of an existing event', async () => {
      const { id } = await newEvent({ capacity: 2 });
      const ann = await insertUser({ name: 'Ann' });
      await addRegistration(id, ann.id, 'CONFIRMED');
      await get(`/events/${id}`);
      await get(`/events/${id}/attendees`);
      expect(await checkCache(await testEm(), testRedis())).toEqual([]);
      const raw = JSON.parse((await testRedis().get(`${PREFIX}event:${id}`))!);
      raw.data.title = 'Tampered';
      await testRedis().set(`${PREFIX}event:${id}`, JSON.stringify(raw), 'PX', 30000);
      const pageKey = (await testRedis().keys(`${PREFIX}event:${id}:v*:attendees:*`))[0];
      const page = JSON.parse((await testRedis().get(pageKey))!);
      page.data.items[0].name = 'Nobody';
      await testRedis().set(pageKey, JSON.stringify(page), 'PX', 30000);
      await testRedis().set(`${PREFIX}event:${id}:none`, '1', 'PX', 30000);
      const found = await checkCache(await testEm(), testRedis());
      expect(found).toEqual(
        expect.arrayContaining([
          expect.stringContaining(`event-entry: ${id} title`),
          expect.stringContaining(`page-entry: ${id}`),
          expect.stringContaining(`none-marker: ${id}`),
        ]),
      );
    });

    it('does not report an entry that readers never serve (version below the floor, or an older epoch)', async () => {
      const { id } = await newEvent({ capacity: 2 });
      await get(`/events/${id}`);
      await t.cache.raiseFloor(`event:${id}`, 5); // v 1 < floor 5: not servable
      const raw = JSON.parse((await testRedis().get(`${PREFIX}event:${id}`))!);
      raw.data.title = 'Old but never served';
      await testRedis().set(`${PREFIX}event:${id}`, JSON.stringify(raw), 'PX', 30000);
      expect(await checkCache(await testEm(), testRedis())).toEqual([]);
      await testRedis().incr(`${PREFIX}epoch`); // every entry is now an older-epoch miss
      expect(await checkCache(await testEm(), testRedis())).toEqual([]);
    });
  });
});
