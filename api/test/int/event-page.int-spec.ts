import { EventEntity } from '../../src/events/infrastructure/persistence/event.entity';
import { createTestApp, TestApp } from '../support/create-test-app';
import { resetDb, testEm } from '../support/db';
import { addRegistration, insertEvent, insertUser } from '../support/factories';
import { flush, testRedis } from '../support/redis';

const DAY = 24 * 3600 * 1000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MISSING = '0190a6f0-0000-7000-8000-000000000000';

/** T061: public event page, my status, attendee and waitlist pages, event list (US3; FR-007; R§6, R§9). */
describe('event page (US3)', () => {
  let t: TestApp;
  let organizer: { id: string; email: string };

  beforeAll(async () => {
    t = await createTestApp({ relay: false, scheduler: false });
  });
  afterAll(async () => t?.close());
  beforeEach(async () => {
    t.hooks.reset();
    await resetDb();
    await flush();
    organizer = await insertUser({ name: 'Organizer Org' });
  });

  const get = (path: string, user?: string) => {
    const r = t.http().get(`/api${path}`);
    return user ? r.set('x-test-user', user) : r;
  };
  const bumpInDb = async (id: string, o: Partial<Pick<EventEntity, 'title' | 'version' | 'confirmedCount' | 'startsAt'>>) => {
    const em = await testEm();
    const e = await em.findOneOrFail(EventEntity, id);
    Object.assign(e, o);
    await em.flush();
  };

  describe('GET /events/:id', () => {
    it('happy: anonymous → the public body, ETag "<v>-open", 304 on If-None-Match, not no-store', async () => {
      const { id } = await insertEvent({ createdBy: organizer.id, title: 'Meetup', capacity: 10 });
      const u = await insertUser();
      await addRegistration(id, u.id, 'CONFIRMED');
      const res = await get(`/events/${id}`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        id,
        title: 'Meetup',
        startsAt: expect.any(String),
        capacity: 10,
        seatsLeft: 9,
        confirmedCount: 1,
        waitlistCount: 0,
        status: 'SCHEDULED',
        started: false,
        organizerName: 'Organizer Org',
        version: 1,
      });
      expect(res.headers.etag).toBe('"1-open"');
      expect(res.headers['cache-control']).not.toBe('no-store');
      const again = await get(`/events/${id}`).set('If-None-Match', '"1-open"');
      expect(again.status).toBe(304);
      expect(again.text).toBe('');
    });

    it('edge: the start time passes → started true and the ETag changes, without any write', async () => {
      const { id } = await insertEvent({ createdBy: organizer.id, startsAt: new Date(Date.now() + 1200) });
      const before = await get(`/events/${id}`);
      expect(before.headers.etag).toBe('"1-open"');
      await sleep(1400);
      const after = await get(`/events/${id}`).set('If-None-Match', '"1-open"');
      expect(after.status).toBe(200);
      expect(after.body.started).toBe(true);
      expect(after.headers.etag).toBe('"1-started"');
    });

    it('negative: an unknown id → 404 NOT_FOUND and a negative cache entry (10 s)', async () => {
      const res = await get(`/events/${MISSING}`);
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('NOT_FOUND');
      const ttl = await testRedis().pttl(`seats:v1:event:${MISSING}:none`);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(11000);
    });

    it('validation: a malformed id → 400 VALIDATION_FAILED field id', async () => {
      const res = await get('/events/not-a-uuid');
      expect(res.status).toBe(400);
      expect(res.body.fields).toEqual([{ field: 'id', rule: 'uuid', params: {} }]);
    });

    it('edge: ?minVersion above the cached version → read from the DB', async () => {
      const { id } = await insertEvent({ createdBy: organizer.id, title: 'Old' });
      expect((await get(`/events/${id}`)).body.title).toBe('Old');
      await bumpInDb(id, { title: 'New', version: 2 });
      expect((await get(`/events/${id}`)).body.title).toBe('Old');
      const fresh = await get(`/events/${id}?minVersion=2`);
      expect(fresh.body).toMatchObject({ title: 'New', version: 2 });
      expect(fresh.headers.etag).toBe('"2-open"');
    });

    it('validation: minVersion 0 or not a number → 400', async () => {
      const { id } = await insertEvent({ createdBy: organizer.id });
      expect((await get(`/events/${id}?minVersion=0`)).status).toBe(400);
      expect((await get(`/events/${id}?minVersion=abc`)).status).toBe(400);
    });

    it('edge: parallel cold reads → one DB load (single-flight); the others share it', async () => {
      const { id } = await insertEvent({ createdBy: organizer.id });
      const first = t.hooks.pause('afterDbReadBeforeRefill');
      const second = t.hooks.pause('afterDbReadBeforeRefill');
      const reads = [1, 2, 3].map(() => get(`/events/${id}`).then((r) => r));
      await first.reached;
      const secondReached = await Promise.race([second.reached.then(() => true), sleep(300).then(() => false)]);
      first.release();
      second.release();
      const done = await Promise.all(reads);
      expect(secondReached).toBe(false);
      expect(done.map((r) => r.status)).toEqual([200, 200, 200]);
    });
  });

  describe('GET /events/:id/me', () => {
    it('negative: anonymous → 401 UNAUTHENTICATED', async () => {
      const { id } = await insertEvent({ createdBy: organizer.id });
      const res = await get(`/events/${id}/me`);
      expect(res.status).toBe(401);
    });

    it('happy: not signed up → {status:null}; no-store; Vary: Authorization; ETag of the event version', async () => {
      const { id } = await insertEvent({ createdBy: organizer.id });
      const u = await insertUser();
      const res = await get(`/events/${id}/me`, u.id);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: null });
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers.vary).toMatch(/Authorization/i);
      expect(res.headers.etag).toBe('"1-open"');
    });

    it('happy: CONFIRMED → {status:"CONFIRMED"}; WAITLISTED → position = 1 + waitlisted with a lower seq', async () => {
      const { id } = await insertEvent({ createdBy: organizer.id, capacity: 1 });
      const [a, b, c, d] = await Promise.all([insertUser(), insertUser(), insertUser(), insertUser()]);
      await addRegistration(id, a.id, 'CONFIRMED');
      await addRegistration(id, b.id, 'WAITLISTED');
      await addRegistration(id, c.id, 'CANCELLED');
      await addRegistration(id, d.id, 'WAITLISTED');
      expect((await get(`/events/${id}/me`, a.id)).body).toEqual({ status: 'CONFIRMED' });
      expect((await get(`/events/${id}/me`, b.id)).body).toEqual({ status: 'WAITLISTED', position: 1 });
      expect((await get(`/events/${id}/me`, d.id)).body).toEqual({ status: 'WAITLISTED', position: 2 });
      expect((await get(`/events/${id}/me`, c.id)).body).toEqual({ status: null });
    });

    it('negative: unknown event → 404', async () => {
      const u = await insertUser();
      expect((await get(`/events/${MISSING}/me`, u.id)).status).toBe(404);
    });
  });

  describe('attendees and waitlist pages', () => {
    it('happy: attendees by confirmed time, names only, with cursors', async () => {
      const { id } = await insertEvent({ createdBy: organizer.id, capacity: 5 });
      for (const name of ['Ann', 'Ben', 'Cat']) {
        const u = await insertUser({ name });
        await addRegistration(id, u.id, 'CONFIRMED');
        await sleep(5);
      }
      const p1 = await get(`/events/${id}/attendees?limit=2`);
      expect(p1.status).toBe(200);
      expect(p1.body.items).toEqual([{ name: 'Ann' }, { name: 'Ben' }]);
      expect(typeof p1.body.nextCursor).toBe('string');
      const p2 = await get(`/events/${id}/attendees?limit=2&cursor=${p1.body.nextCursor}`);
      expect(p2.body).toEqual({ items: [{ name: 'Cat' }], nextCursor: null });
    });

    it('happy: waitlist by seq with positions that continue across pages; cancelled rows skipped', async () => {
      const { id } = await insertEvent({ createdBy: organizer.id, capacity: 1 });
      await addRegistration(id, (await insertUser({ name: 'Seat' })).id, 'CONFIRMED');
      for (const [name, status] of [['W1', 'WAITLISTED'], ['Gone', 'CANCELLED'], ['W2', 'WAITLISTED'], ['W3', 'WAITLISTED']] as const) {
        await addRegistration(id, (await insertUser({ name })).id, status);
      }
      const p1 = await get(`/events/${id}/waitlist?limit=2`);
      expect(p1.body.items).toEqual([
        { name: 'W1', position: 1 },
        { name: 'W2', position: 2 },
      ]);
      const p2 = await get(`/events/${id}/waitlist?limit=2&cursor=${p1.body.nextCursor}`);
      expect(p2.body).toEqual({ items: [{ name: 'W3', position: 3 }], nextCursor: null });
    });

    it('validation: limit 0 / 101 and a bad cursor → 400; unknown event → 404', async () => {
      const { id } = await insertEvent({ createdBy: organizer.id });
      expect((await get(`/events/${id}/attendees?limit=0`)).status).toBe(400);
      expect((await get(`/events/${id}/waitlist?limit=101`)).status).toBe(400);
      const bad = await get(`/events/${id}/attendees?cursor=%%%`);
      expect(bad.status).toBe(400);
      expect((await get(`/events/${MISSING}/attendees`)).status).toBe(404);
    });
  });

  describe('GET /events', () => {
    it('happy: upcoming SCHEDULED events by start time with cursors; cancelled and started ones left out', async () => {
      const soon = await insertEvent({ createdBy: organizer.id, title: 'Soon', startsAt: new Date(Date.now() + DAY) });
      await insertEvent({ createdBy: organizer.id, title: 'Later', startsAt: new Date(Date.now() + 3 * DAY) });
      await insertEvent({ createdBy: organizer.id, title: 'Mid', startsAt: new Date(Date.now() + 2 * DAY) });
      await insertEvent({ createdBy: organizer.id, title: 'Cancelled', status: 'CANCELLED' });
      await insertEvent({ createdBy: organizer.id, title: 'Past', startsAt: new Date(Date.now() - DAY) });
      const p1 = await get('/events?limit=2');
      expect(p1.status).toBe(200);
      expect(p1.body.items.map((e: { title: string }) => e.title)).toEqual(['Soon', 'Mid']);
      expect(p1.body.items[0]).toEqual({
        id: soon.id,
        title: 'Soon',
        startsAt: expect.any(String),
        capacity: 10,
        seatsLeft: 10,
        organizerName: 'Organizer Org',
      });
      const p2 = await get(`/events?limit=2&cursor=${p1.body.nextCursor}`);
      expect(p2.body.items.map((e: { title: string }) => e.title)).toEqual(['Later']);
      expect(p2.body.nextCursor).toBeNull();
    });

    it('edge: seats per row come from the event summaries (a raised floor shows the new count)', async () => {
      const { id } = await insertEvent({ createdBy: organizer.id, capacity: 10 });
      expect((await get('/events')).body.items[0].seatsLeft).toBe(10);
      await bumpInDb(id, { confirmedCount: 3, version: 2 });
      expect((await get('/events')).body.items[0].seatsLeft).toBe(10);
      await t.cache.raiseFloor(`event:${id}`, 2);
      // R§9: within 2 s of the raise one read may still get the stale row while its refill runs in the background.
      await get('/events');
      await sleep(200);
      expect((await get('/events')).body.items[0].seatsLeft).toBe(7);
    });

    it('validation: limit 101 or a bad cursor → 400', async () => {
      expect((await get('/events?limit=101')).status).toBe(400);
      expect((await get('/events?cursor=!!')).status).toBe(400);
    });
  });

  it('negative (FR-007): no email field and no seeded email in any public body', async () => {
    const attendee = await insertUser({ name: 'Visible Name' });
    const waiter = await insertUser({ name: 'Waiting Name' });
    const { id } = await insertEvent({ createdBy: organizer.id, capacity: 1 });
    await addRegistration(id, attendee.id, 'CONFIRMED');
    await addRegistration(id, waiter.id, 'WAITLISTED');
    const bodies = [
      (await get('/events')).text,
      (await get(`/events/${id}`)).text,
      (await get(`/events/${id}/attendees`)).text,
      (await get(`/events/${id}/waitlist`)).text,
    ];
    for (const text of bodies) {
      expect(text).not.toMatch(/"email"/);
      for (const email of [organizer.email, attendee.email, waiter.email]) expect(text).not.toContain(email);
    }
  });

  describe('coverage review 2026-12-19', () => {
    const cursor = (o: object) => Buffer.from(JSON.stringify(o), 'utf8').toString('base64url');

    it('edge: If-None-Match with a list, a weak tag or * → 304; another tag → 200', async () => {
      const { id } = await insertEvent({ createdBy: organizer.id });
      expect((await get(`/events/${id}`).set('If-None-Match', '"9-open", "1-open"')).status).toBe(304);
      expect((await get(`/events/${id}`).set('If-None-Match', 'W/"1-open"')).status).toBe(304);
      expect((await get(`/events/${id}`).set('If-None-Match', '*')).status).toBe(304);
      expect((await get(`/events/${id}`).set('If-None-Match', '"1-started"')).status).toBe(200);
    });

    it('edge: GET /events/:id/me answers 304 to its own ETag', async () => {
      const { id } = await insertEvent({ createdBy: organizer.id });
      const u = await insertUser();
      const res = await get(`/events/${id}/me`, u.id).set('If-None-Match', '"1-open"');
      expect(res.status).toBe(304);
    });

    it('edge: empty attendee and waitlist pages; unknown event waitlist → 404', async () => {
      const { id } = await insertEvent({ createdBy: organizer.id });
      expect((await get(`/events/${id}/attendees`)).body).toEqual({ items: [], nextCursor: null });
      expect((await get(`/events/${id}/waitlist`)).body).toEqual({ items: [], nextCursor: null });
      expect((await get(`/events/${MISSING}/waitlist`)).status).toBe(404);
    });

    it('validation: a well-formed cursor of the wrong shape → 400 cursor (list, attendees, waitlist)', async () => {
      const { id } = await insertEvent({ createdBy: organizer.id });
      const bad = cursor({ seq: 'x', at: 1, id: 'nope', startsAt: 'never' });
      for (const path of [`/events?cursor=${bad}`, `/events/${id}/attendees?cursor=${bad}`, `/events/${id}/waitlist?cursor=${bad}`]) {
        const res = await get(path);
        expect(res.status).toBe(400);
        expect(res.body.fields).toEqual([{ field: 'cursor', rule: 'cursor', params: {} }]);
      }
    });

    it('edge: a cached list page leaves out an event cancelled or started since it was cached', async () => {
      const a = await insertEvent({ createdBy: organizer.id, title: 'A', startsAt: new Date(Date.now() + DAY) });
      const b = await insertEvent({ createdBy: organizer.id, title: 'B', startsAt: new Date(Date.now() + 2 * DAY) });
      const c = await insertEvent({ createdBy: organizer.id, title: 'C', startsAt: new Date(Date.now() + 3 * DAY) });
      expect((await get('/events')).body.items.map((e: { title: string }) => e.title)).toEqual(['A', 'B', 'C']);
      const em = await testEm();
      const ea = await em.findOneOrFail(EventEntity, a.id);
      ea.status = 'CANCELLED';
      ea.version = 2;
      const eb = await em.findOneOrFail(EventEntity, b.id);
      eb.startsAt = new Date(Date.now() - 1000);
      eb.version = 2;
      await em.flush();
      await t.cache.raiseFloor(`event:${a.id}`, 2);
      await t.cache.raiseFloor(`event:${b.id}`, 2);
      await get('/events');
      await sleep(200);
      expect((await get('/events')).body.items.map((e: { id: string }) => e.id)).toEqual([c.id]);
    });
  });
});
