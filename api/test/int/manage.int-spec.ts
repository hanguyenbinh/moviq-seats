import { v7 as uuidv7 } from 'uuid';
import { EventEntity } from '../../src/events/infrastructure/persistence/event.entity';
import { PromotionEntity, PromotionReason } from '../../src/events/infrastructure/persistence/promotion.entity';
import { createTestApp, ik, TestApp } from '../support/create-test-app';
import { resetDb, testEm } from '../support/db';
import { addRegistration, insertEvent, insertUser, TestUser } from '../support/factories';
import { flush } from '../support/redis';

const MISSING = '0190a6f0-0000-7000-8000-000000000000';

/** T112: the organizer view `GET /events/:id/manage` (US6; FR-019, FR-045; contracts/api.md §Events; R§9 names generation). */
describe('organizer view (US6)', () => {
  let t: TestApp;
  let organizer: TestUser;
  let admin: TestUser;
  let stranger: TestUser;

  beforeAll(async () => {
    t = await createTestApp({ scheduler: false });
  });
  afterAll(async () => t?.close());
  beforeEach(async () => {
    t.hooks.reset();
    await resetDb();
    await flush();
    organizer = await insertUser({ name: 'Organizer Org', email: 'org@seats.test' });
    admin = await insertUser({ role: 'ADMIN', name: 'Root' });
    stranger = await insertUser({ name: 'Stranger' });
  });

  const manage = (id: string, query: string, as?: TestUser) => {
    const r = t.http().get(`/api/events/${id}/manage${query}`);
    return as ? r.set('x-test-user', as.id) : r;
  };
  const get = (path: string, as?: TestUser) => {
    const r = t.http().get(`/api${path}`);
    return as ? r.set('x-test-user', as.id) : r;
  };
  const adminSend = (method: 'post' | 'delete', path: string) =>
    t.http()[method](`/api${path}`).set('x-test-user', admin.id).set('Idempotency-Key', ik());
  const addPromotion = async (eventId: string, registrationId: string, reason: PromotionReason): Promise<string> => {
    const em = await testEm();
    const p = em.create(PromotionEntity, { id: uuidv7(), eventId, registrationId, freedByRegistrationId: null, reason });
    await em.flush();
    return p.id;
  };

  /** Capacity 2: two CONFIRMED (Ann, Bob), three WAITLISTED (Cy, Di, Ed), two promotion rows. */
  async function fullEvent() {
    const { id } = await insertEvent({ createdBy: organizer.id, capacity: 2 });
    const users: Record<string, TestUser> = {};
    for (const n of ['Ann', 'Bob', 'Cy', 'Di', 'Ed']) users[n] = await insertUser({ name: n, email: `${n.toLowerCase()}@seats.test` });
    const regs: Record<string, { id: string; seq: number }> = {};
    for (const n of ['Ann', 'Bob']) regs[n] = await addRegistration(id, users[n].id, 'CONFIRMED');
    for (const n of ['Cy', 'Di', 'Ed']) regs[n] = await addRegistration(id, users[n].id, 'WAITLISTED');
    return { id, users, regs };
  }

  describe('access', () => {
    it('happy: the organizer gets 200 with emails; Cache-Control: no-store', async () => {
      const { id } = await fullEvent();
      const res = await manage(id, '?list=attendees', organizer);
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).toEqual({
        items: [
          expect.objectContaining({ name: 'Ann', email: 'ann@seats.test' }),
          expect.objectContaining({ name: 'Bob', email: 'bob@seats.test' }),
        ],
        nextCursor: null,
      });
    });

    it('happy: an admin who is not the organizer gets 200', async () => {
      const { id } = await fullEvent();
      const res = await manage(id, '?list=waitlist', admin);
      expect(res.status).toBe(200);
      expect(res.body.items.map((i: { name: string }) => i.name)).toEqual(['Cy', 'Di', 'Ed']);
    });

    it('negative: another user → 403 NOT_EVENT_OWNER on every list; nothing is returned', async () => {
      const { id } = await fullEvent();
      for (const list of ['attendees', 'waitlist', 'promotions']) {
        const res = await manage(id, `?list=${list}`, stranger);
        expect([res.status, res.body.code, res.body.items]).toEqual([403, 'NOT_EVENT_OWNER', undefined]);
      }
    });

    it('negative: anonymous → 401; an unknown event → 404 for the organizer and for an admin; a malformed id → 400', async () => {
      const { id } = await fullEvent();
      expect((await manage(id, '?list=attendees')).status).toBe(401);
      expect((await manage(MISSING, '?list=attendees', organizer)).body.code).toBe('NOT_FOUND');
      expect((await manage(MISSING, '?list=attendees', admin)).status).toBe(404);
      const bad = await manage('not-a-uuid', '?list=attendees', organizer);
      expect([bad.status, bad.body.fields]).toEqual([400, [{ field: 'id', rule: 'uuid', params: {} }]]);
    });

    it('negative: the manage route is not a public read (the public attendees route answers without emails)', async () => {
      const { id } = await fullEvent();
      const pub = await get(`/events/${id}/attendees`);
      expect(pub.status).toBe(200);
      expect(JSON.stringify(pub.body)).not.toContain('@seats.test');
    });
  });

  describe('lists', () => {
    it('happy: no ?list → attendees; unknown ?list → 400 VALIDATION_FAILED field list', async () => {
      const { id } = await fullEvent();
      const none = await manage(id, '', organizer);
      expect(none.body.items.map((i: { name: string }) => i.name)).toEqual(['Ann', 'Bob']);
      const bad = await manage(id, '?list=everything', organizer);
      expect([bad.status, bad.body.fields]).toEqual([400, [{ field: 'list', rule: 'oneOf', params: { values: ['attendees', 'waitlist', 'promotions'] } }]]);
    });

    it('happy: attendees by confirmed time with registrationId, name, email, confirmedAt', async () => {
      const { id, regs } = await fullEvent();
      const res = await manage(id, '?list=attendees', organizer);
      expect(res.body.items).toEqual([
        { registrationId: regs.Ann.id, name: 'Ann', email: 'ann@seats.test', confirmedAt: expect.any(String) },
        { registrationId: regs.Bob.id, name: 'Bob', email: 'bob@seats.test', confirmedAt: expect.any(String) },
      ]);
      expect(Number.isNaN(Date.parse(res.body.items[0].confirmedAt))).toBe(false);
    });

    it('happy: waitlist by seq with position = 1 + waitlisted with a lower seq (also on the second page)', async () => {
      const { id, regs } = await fullEvent();
      const first = await manage(id, '?list=waitlist&limit=2', organizer);
      expect(first.body.items).toEqual([
        { registrationId: regs.Cy.id, name: 'Cy', email: 'cy@seats.test', position: 1 },
        { registrationId: regs.Di.id, name: 'Di', email: 'di@seats.test', position: 2 },
      ]);
      const second = await manage(id, `?list=waitlist&limit=2&cursor=${first.body.nextCursor}`, organizer);
      expect(second.body).toEqual({ items: [{ registrationId: regs.Ed.id, name: 'Ed', email: 'ed@seats.test', position: 3 }], nextCursor: null });
    });

    it('happy: promotions newest first with name, email, reason, createdAt', async () => {
      const { id, regs } = await fullEvent();
      await addPromotion(id, regs.Ann.id, 'CAPACITY_INCREASE');
      await addPromotion(id, regs.Bob.id, 'CANCEL');
      const res = await manage(id, '?list=promotions', organizer);
      expect(res.body.items).toEqual([
        { registrationId: regs.Bob.id, name: 'Bob', email: 'bob@seats.test', reason: 'CANCEL', createdAt: expect.any(String) },
        { registrationId: regs.Ann.id, name: 'Ann', email: 'ann@seats.test', reason: 'CAPACITY_INCREASE', createdAt: expect.any(String) },
      ]);
      expect(res.body.nextCursor).toBeNull();
    });

    it('edge: an event with no promotions and no waitlist → empty pages with nextCursor null', async () => {
      const { id } = await insertEvent({ createdBy: organizer.id });
      for (const list of ['attendees', 'waitlist', 'promotions']) {
        expect((await manage(id, `?list=${list}`, organizer)).body).toEqual({ items: [], nextCursor: null });
      }
    });

    it('edge: only rows of this event; CANCELLED rows are not listed', async () => {
      const { id } = await fullEvent();
      const other = await insertEvent({ createdBy: organizer.id });
      const u = await insertUser({ name: 'Elsewhere' });
      await addRegistration(other.id, u.id, 'CONFIRMED');
      const gone = await insertUser({ name: 'Gone' });
      await addRegistration(id, gone.id, 'CANCELLED');
      const res = await manage(id, '?list=attendees', organizer);
      expect(res.body.items.map((i: { name: string }) => i.name)).toEqual(['Ann', 'Bob']);
    });
  });

  describe('paging (cursor, limit ≤ 100)', () => {
    it('happy: attendees 5 rows, limit 2 → pages of 2, 2, 1; no row twice; the last page has nextCursor null', async () => {
      const { id } = await insertEvent({ createdBy: organizer.id, capacity: 10 });
      const names: string[] = [];
      for (let i = 0; i < 5; i++) {
        const u = await insertUser({ name: `P${i}` });
        await addRegistration(id, u.id, 'CONFIRMED');
        names.push(`P${i}`);
      }
      const seen: string[] = [];
      const sizes: number[] = [];
      let cursor: string | null = null;
      do {
        const res: { body: { items: Array<{ name: string }>; nextCursor: string | null } } = await manage(
          id,
          `?list=attendees&limit=2${cursor ? `&cursor=${cursor}` : ''}`,
          organizer,
        );
        sizes.push(res.body.items.length);
        seen.push(...res.body.items.map((i) => i.name));
        cursor = res.body.nextCursor;
      } while (cursor);
      expect(sizes).toEqual([2, 2, 1]);
      expect(seen).toEqual(names);
    });

    it('happy: promotions page by cursor, newest first, no row twice', async () => {
      const { id, regs } = await fullEvent();
      const ids: string[] = [];
      for (const n of ['Ann', 'Bob', 'Cy']) ids.push(await addPromotion(id, regs[n].id, 'SWEEPER'));
      const first = await manage(id, '?list=promotions&limit=2', organizer);
      expect(first.body.items.map((i: { name: string }) => i.name)).toEqual(['Cy', 'Bob']);
      expect(first.body.nextCursor).toEqual(expect.any(String));
      const second = await manage(id, `?list=promotions&limit=2&cursor=${first.body.nextCursor}`, organizer);
      expect(second.body.items.map((i: { name: string }) => i.name)).toEqual(['Ann']);
      expect(second.body.nextCursor).toBeNull();
    });

    it('validation: limit 100 is accepted; 0, 101, abc → 400 field limit; a bad cursor, or another list\'s cursor → 400 field cursor', async () => {
      const { id } = await fullEvent();
      expect((await manage(id, '?list=attendees&limit=100', organizer)).status).toBe(200);
      for (const limit of ['0', '101', 'abc']) {
        const res = await manage(id, `?list=attendees&limit=${limit}`, organizer);
        expect([res.status, res.body.fields?.[0]?.field]).toEqual([400, 'limit']);
      }
      expect((await manage(id, '?list=attendees&cursor=!!', organizer)).body.fields[0].field).toBe('cursor');
      const wl = await manage(id, '?list=waitlist&limit=1', organizer);
      const wrong = await manage(id, `?list=attendees&cursor=${wl.body.nextCursor}`, organizer);
      expect([wrong.status, wrong.body.fields[0].field]).toEqual([400, 'cursor']);
    });

    it('validation: the checks run before any data is read — a bad limit from a stranger is 400, not 403', async () => {
      const { id } = await fullEvent();
      expect((await manage(id, '?list=attendees&limit=0', stranger)).status).toBe(400);
    });
  });

  describe('deleted users and a gone organizer (FR-045, FR-017)', () => {
    it('edge: a deleted attendee, waitlisted user and promoted user show as {name: null, deleted: true}', async () => {
      const { id } = await insertEvent({ createdBy: organizer.id, capacity: 1 });
      // Same shape as `User.delete` writes (user.ts: name 'Deleted user', email deleted+<id>@invalid).
      const gone = await insertUser({ status: 'DELETED', name: 'Deleted user' });
      const live = await insertUser({ name: 'Live', email: 'live@seats.test' });
      const confirmed = await addRegistration(id, gone.id, 'CONFIRMED');
      const waiting = await addRegistration(id, (await insertUser({ status: 'DELETED', name: 'Deleted user' })).id, 'WAITLISTED');
      const second = await addRegistration(id, live.id, 'WAITLISTED');
      await addPromotion(id, confirmed.id, 'USER_DELETED');
      const att = await manage(id, '?list=attendees', organizer);
      expect(att.body.items[0]).toMatchObject({ registrationId: confirmed.id, name: null, deleted: true });
      const wl = await manage(id, '?list=waitlist', organizer);
      expect(wl.body.items).toEqual([
        expect.objectContaining({ registrationId: waiting.id, name: null, deleted: true, position: 1 }),
        expect.objectContaining({ registrationId: second.id, name: 'Live', position: 2 }),
      ]);
      expect(wl.body.items[1].deleted).toBeUndefined();
      const pr = await manage(id, '?list=promotions', organizer);
      expect(pr.body.items).toEqual([expect.objectContaining({ registrationId: confirmed.id, name: null, deleted: true, reason: 'USER_DELETED' })]);
    });

    it('edge: the organizer disabled by an admin → event, counters and attendees unchanged; the admin still manages it', async () => {
      const { id } = await fullEvent();
      const before = await get(`/events/${id}`);
      expect((await adminSend('post', `/admin/users/${organizer.id}/disable`)).status).toBe(200);
      await t.drain();
      const em = await testEm();
      const row = await em.findOneOrFail(EventEntity, id, { refresh: true });
      expect([row.status, row.confirmedCount, row.waitlistCount, row.capacity]).toEqual(['SCHEDULED', 2, 3, 2]);
      const after = await get(`/events/${id}`);
      expect(after.body).toMatchObject({ confirmedCount: 2, waitlistCount: 3, status: 'SCHEDULED', organizerName: before.body.organizerName });
      expect((await get(`/events/${id}/attendees`)).body.items).toEqual([{ name: 'Ann' }, { name: 'Bob' }]);
      const view = await manage(id, '?list=attendees', admin);
      expect([view.status, view.body.items.length]).toEqual([200, 2]);
      // the disabled organizer is a 401 caller (R§4 re-check), never a 200
      expect((await manage(id, '?list=attendees', organizer)).status).toBe(401);
    });

    it('edge: the organizer deleted → events, counters and attendees unchanged; organizerName becomes "Deleted user" in /events/:id (names generation)', async () => {
      const { id } = await fullEvent();
      expect((await get(`/events/${id}`)).body.organizerName).toBe('Organizer Org'); // primes event:{id} with the old name
      expect((await adminSend('delete', `/admin/users/${organizer.id}`)).status).toBe(202);
      await t.drain();
      const page = await get(`/events/${id}`);
      expect(page.body).toMatchObject({ organizerName: 'Deleted user', confirmedCount: 2, waitlistCount: 3, status: 'SCHEDULED', capacity: 2 });
      expect((await get(`/events/${id}/attendees`)).body.items).toEqual([{ name: 'Ann' }, { name: 'Bob' }]);
      expect((await get(`/events/${id}/waitlist`)).body.items.map((i: { name: string }) => i.name)).toEqual(['Cy', 'Di', 'Ed']);
      expect((await get('/events')).body.items).toEqual([expect.objectContaining({ id, organizerName: 'Deleted user' })]);
      const view = await manage(id, '?list=attendees', admin);
      expect([view.status, view.body.items.map((i: { name: string }) => i.name)]).toEqual([200, ['Ann', 'Bob']]);
    });
  });
});
