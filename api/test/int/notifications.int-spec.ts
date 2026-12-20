import { v7 as uuidv7 } from 'uuid';
import { ConsumerRegistry } from '../../src/app.module';
import { NotificationEntity, NotificationKind } from '../../src/notifications/infrastructure/persistence/notification.entity';
import { DeliveredEvent, OutboxType } from '../../src/shared/application/outbox';
import { InboxEntity } from '../../src/shared/infrastructure/persistence/inbox.entity';
import { OutboxEventEntity } from '../../src/shared/infrastructure/persistence/outbox-event.entity';
import { createTestApp, ik, TestApp } from '../support/create-test-app';
import { resetDb, testEm } from '../support/db';
import { insertEvent, insertUser, TestUser } from '../support/factories';
import { flush } from '../support/redis';

/** T106: US7 notifications (FR-020, FR-043; R§7 inbox, R§8; contracts/api.md §Events). */
describe('notifications (US7)', () => {
  let t: TestApp;
  let org: TestUser;
  let admin: TestUser;

  const as = (u: TestUser) => ({ 'x-test-user': u.id });
  const signUp = (eventId: string, u: TestUser) =>
    t.http().post(`/api/events/${eventId}/registrations`).set(as(u)).set('Idempotency-Key', ik());
  const cancel = (eventId: string, u: TestUser) =>
    t.http().delete(`/api/events/${eventId}/registrations/me`).set(as(u)).set('Idempotency-Key', ik());
  const list = (u: TestUser, qs = '') => t.http().get(`/api/notifications${qs}`).set(as(u));
  const markRead = (u: TestUser) => t.http().post('/api/notifications/read').set(as(u));
  const rows = async (u: TestUser) =>
    (await testEm()).find(NotificationEntity, { userId: u.id }, { orderBy: { occurredAt: 'asc', id: 'asc' } });
  const kinds = async (u: TestUser) => (await rows(u)).map((n) => n.kind);

  /** A notification row with a chosen time, written through the ORM (order, cursor and ETag cases). */
  const seed = async (u: TestUser, at: Date, o: { id?: string; readAt?: Date | null; kind?: NotificationKind } = {}) => {
    const em = await testEm();
    const n = em.create(NotificationEntity, {
      id: o.id ?? uuidv7(),
      userId: u.id,
      eventId: null,
      kind: o.kind ?? 'CONFIRMED',
      messageKey: 'notifications.confirmed',
      params: { eventTitle: 'Seed', startsAt: '2027-01-01T00:00:00.000Z' },
      occurredAt: at,
      readAt: o.readAt ?? null,
    });
    await em.flush();
    return n.id;
  };
  const at = (s: number) => new Date(Date.UTC(2026, 11, 19, 10, 0, s));
  const ID = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;

  beforeAll(async () => {
    t = await createTestApp({ scheduler: false });
  });
  afterAll(async () => t?.close());
  beforeEach(async () => {
    t.hooks.reset();
    await resetDb();
    await flush();
    org = await insertUser();
    admin = await insertUser({ role: 'ADMIN' });
  });

  describe('one notification per kind (FR-020), driven by real use cases and the relay', () => {
    it('happy: sign-up with a free seat → CONFIRMED with key notification.confirmed and the event title and start', async () => {
      const start = new Date(Date.now() + 5 * 24 * 3600 * 1000);
      const ev = await insertEvent({ createdBy: org.id, capacity: 2, title: 'Intro to TypeScript', startsAt: start });
      const u = await insertUser();
      expect((await signUp(ev.id, u)).status).toBe(201);
      await t.drain();
      const res = await list(u);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        items: [
          {
            id: expect.any(String),
            kind: 'CONFIRMED',
            messageKey: 'notifications.confirmed',
            params: { eventTitle: 'Intro to TypeScript', startsAt: start.toISOString() },
            occurredAt: expect.any(String),
            readAt: null,
          },
        ],
        unread: 1,
        nextCursor: null,
      });
      expect((await rows(u))[0]).toMatchObject({ eventId: ev.id });
    });

    it('happy: sign-up on a full event → WAITLISTED with params.position (1-based)', async () => {
      const ev = await insertEvent({ createdBy: org.id, capacity: 1, title: 'Full house' });
      const [a, b, c] = [await insertUser(), await insertUser(), await insertUser()];
      for (const u of [a, b, c]) await signUp(ev.id, u);
      await t.drain();
      expect(await kinds(a)).toEqual(['CONFIRMED']);
      const [nb] = await rows(b);
      expect(nb).toMatchObject({ kind: 'WAITLISTED', messageKey: 'notifications.waitlisted' });
      expect(nb.params).toMatchObject({ eventTitle: 'Full house', position: 1 });
      expect((await rows(c))[0].params).toMatchObject({ position: 2 });
    });

    it('happy: a confirmed user cancels → the first on the waitlist gets PROMOTED; the canceller gets nothing new', async () => {
      const ev = await insertEvent({ createdBy: org.id, capacity: 1, title: 'Promo' });
      const [a, b] = [await insertUser(), await insertUser()];
      await signUp(ev.id, a);
      await signUp(ev.id, b);
      expect((await cancel(ev.id, a)).status).toBe(200);
      await t.drain();
      expect(await kinds(b)).toEqual(['WAITLISTED', 'PROMOTED']);
      const promoted = (await rows(b))[1];
      expect(promoted).toMatchObject({ messageKey: 'notifications.promoted', eventId: ev.id });
      expect(promoted.params).toMatchObject({ eventTitle: 'Promo' });
      expect(promoted.params).not.toHaveProperty('position');
      // Self cancel: no notification for the canceller (FR-020).
      expect(await kinds(a)).toEqual(['CONFIRMED']);
    });

    it('happy: admin removes an attendee → that user gets REMOVED_BY_ADMIN; the promoted one gets PROMOTED', async () => {
      const ev = await insertEvent({ createdBy: org.id, capacity: 1, title: 'Admin remove' });
      const [a, b] = [await insertUser(), await insertUser()];
      await signUp(ev.id, a);
      await signUp(ev.id, b);
      const reg = (await (await testEm()).find(OutboxEventEntity, { type: 'RegistrationConfirmed' }))[0].aggregateId;
      const res = await t.http().delete(`/api/admin/events/${ev.id}/registrations/${reg}`).set(as(admin)).set('Idempotency-Key', ik());
      expect(res.status).toBe(200);
      await t.drain();
      expect(await kinds(a)).toEqual(['CONFIRMED', 'REMOVED_BY_ADMIN']);
      expect((await rows(a))[1]).toMatchObject({ messageKey: 'notifications.removedByAdmin', eventId: ev.id });
      expect(await kinds(b)).toEqual(['WAITLISTED', 'PROMOTED']);
    });

    it('happy: admin cancels the event → every signed-up user (confirmed and waitlisted) gets EVENT_CANCELLED; nobody else', async () => {
      const ev = await insertEvent({ createdBy: org.id, capacity: 1, title: 'Cancelled soon' });
      const [a, b, bystander] = [await insertUser(), await insertUser(), await insertUser()];
      await signUp(ev.id, a);
      await signUp(ev.id, b);
      const res = await t.http().post(`/api/admin/events/${ev.id}/cancel`).set(as(admin)).set('Idempotency-Key', ik());
      expect(res.status).toBe(200);
      await t.drain();
      expect((await kinds(a)).pop()).toBe('EVENT_CANCELLED');
      expect((await kinds(b)).pop()).toBe('EVENT_CANCELLED');
      expect((await rows(a)).pop()).toMatchObject({ messageKey: 'notifications.eventCancelled', eventId: ev.id });
      expect(await rows(bystander)).toEqual([]);
      expect(await rows(org)).toEqual([]);
    });

    it('negative: user deletion frees a seat → the deleted user gets no cancel notification; the promoted one does', async () => {
      const ev = await insertEvent({ createdBy: org.id, capacity: 1 });
      const [a, b] = [await insertUser(), await insertUser()];
      await signUp(ev.id, a);
      await signUp(ev.id, b);
      const res = await t.http().delete(`/api/admin/users/${a.id}`).set(as(admin)).set('Idempotency-Key', ik());
      expect(res.status).toBe(202);
      await t.drain();
      expect(await kinds(a)).toEqual(['CONFIRMED']);
      expect(await kinds(b)).toEqual(['WAITLISTED', 'PROMOTED']);
    });
  });

  describe('redelivery', () => {
    const delivery = async (type: OutboxType): Promise<DeliveredEvent> => {
      const e = (await (await testEm()).find(OutboxEventEntity, { type }, { orderBy: { id: 'desc' }, limit: 1 }))[0];
      return { outboxId: e.id, type: e.type as OutboxType, aggregateType: e.aggregateType, aggregateId: e.aggregateId, payload: e.payload, occurredAt: e.occurredAt };
    };
    const consumer = () => t.app.get(ConsumerRegistry).all().find((c) => c.name === 'notifications')!;

    it('edge: the same outbox event delivered again, in turn and in parallel → still one row and one inbox row', async () => {
      const ev = await insertEvent({ createdBy: org.id });
      const u = await insertUser();
      await signUp(ev.id, u);
      await t.drain();
      const e = await delivery('RegistrationConfirmed');
      expect(await consumer().handle(e)).toBe('done');
      await Promise.all([consumer().handle(e), consumer().handle(e)]);
      expect(await rows(u)).toHaveLength(1);
      expect(await (await testEm()).count(InboxEntity, { consumer: 'notifications', outboxId: e.outboxId })).toBe(1);
      expect((await list(u)).body.unread).toBe(1);
    });

    it('edge: a delivery whose event row cannot be read fails (retry) and leaves no inbox row, so the retry can succeed', async () => {
      const u = await insertUser();
      const bad: DeliveredEvent = {
        outboxId: '9999999',
        type: 'RegistrationConfirmed',
        aggregateType: 'registration',
        aggregateId: uuidv7(),
        payload: { v: 1, data: { eventId: uuidv7(), userId: u.id }, meta: { correlationId: 'r', aggregateVersion: 1 } },
        occurredAt: new Date(),
      };
      await expect(consumer().handle(bad)).rejects.toThrow();
      expect(await (await testEm()).count(InboxEntity, { consumer: 'notifications' })).toBe(0);
      expect(await rows(u)).toEqual([]);
    });
  });

  describe('GET /api/notifications', () => {
    it('happy: newest first by (occurred_at desc, id desc); a tie on time is broken by id desc', async () => {
      const u = await insertUser();
      await seed(u, at(1), { id: ID(1) });
      await seed(u, at(3), { id: ID(2) });
      await seed(u, at(3), { id: ID(3) });
      await seed(u, at(2), { id: ID(4) });
      const res = await list(u);
      expect(res.body.items.map((i: { id: string }) => i.id)).toEqual([ID(3), ID(2), ID(4), ID(1)]);
    });

    it('happy: cursor paging walks every row once, no gap and no repeat, nextCursor null at the end', async () => {
      const u = await insertUser();
      for (let i = 1; i <= 5; i++) await seed(u, at(i % 2 === 0 ? 2 : i), { id: ID(i) });
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const res = await list(u, `?limit=2${cursor ? `&cursor=${cursor}` : ''}`);
        expect(res.status).toBe(200);
        seen.push(...res.body.items.map((i: { id: string }) => i.id));
        cursor = res.body.nextCursor;
        pages += 1;
      } while (cursor);
      expect(pages).toBe(3);
      const all = (await list(u)).body.items.map((i: { id: string }) => i.id);
      expect(seen).toEqual(all);
      expect(new Set(seen).size).toBe(5);
    });

    it('edge: shows only the caller rows; unread counts only the caller unread rows', async () => {
      const [u, other] = [await insertUser(), await insertUser()];
      await seed(u, at(1));
      await seed(u, at(2), { readAt: at(5) });
      await seed(other, at(3));
      const res = await list(u);
      expect(res.body.items).toHaveLength(2);
      expect(res.body.unread).toBe(1);
      expect((await list(await insertUser())).body).toEqual({ items: [], unread: 0, nextCursor: null });
    });

    it('happy: Cache-Control no-store and ETag "<newest occurred_at>-<newest id>-<unread>"', async () => {
      const u = await insertUser();
      await seed(u, at(1), { id: ID(1) });
      await seed(u, at(2), { id: ID(2) });
      const res = await list(u);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers.etag).toBe(`"${at(2).toISOString()}-${ID(2)}-2"`);
    });

    it('happy: If-None-Match with the current ETag → 304 and no body; after a new notification → 200 with a new ETag', async () => {
      const u = await insertUser();
      await seed(u, at(1));
      const first = await list(u);
      const same = await list(u).set('If-None-Match', first.headers.etag);
      expect(same.status).toBe(304);
      expect(same.text).toBe('');
      expect(same.headers['cache-control']).toBe('no-store');
      await seed(u, at(2));
      const next = await list(u).set('If-None-Match', first.headers.etag);
      expect(next.status).toBe(200);
      expect(next.headers.etag).not.toBe(first.headers.etag);
      expect(next.body.items).toHaveLength(2);
    });

    it('edge: mark read changes the ETag (unread moves) so the client refetches', async () => {
      const u = await insertUser();
      await seed(u, at(1));
      const before = (await list(u)).headers.etag;
      expect((await markRead(u)).status).toBe(204);
      const res = await list(u).set('If-None-Match', before);
      expect(res.status).toBe(200);
      expect(res.body.unread).toBe(0);
      expect(res.headers.etag).toBe(`"${at(1).toISOString()}-${res.body.items[0].id}-0"`);
    });

    it('edge: a user with no rows has a stable ETag and gets 304 on the second call', async () => {
      const u = await insertUser();
      const first = await list(u);
      expect(first.headers.etag).toBe('"0-0-0"');
      expect((await list(u).set('If-None-Match', first.headers.etag)).status).toBe(304);
    });

    it('edge: another user ETag never matches (the tag carries this user newest row)', async () => {
      const [u, other] = [await insertUser(), await insertUser()];
      await seed(u, at(1));
      await seed(other, at(7));
      const tag = (await list(other)).headers.etag;
      expect((await list(u).set('If-None-Match', tag)).status).toBe(200);
    });

    it('validation: bad cursor, limit 0, limit 101 → 400 VALIDATION_FAILED', async () => {
      const u = await insertUser();
      const bad = await list(u, '?cursor=not-a-cursor!');
      expect(bad.status).toBe(400);
      expect(bad.body.fields).toEqual([{ field: 'cursor', rule: 'cursor', params: {} }]);
      const wrongShape = Buffer.from(JSON.stringify({ at: 'nope', id: 'x' })).toString('base64url');
      expect((await list(u, `?cursor=${wrongShape}`)).status).toBe(400);
      expect((await list(u, '?limit=0')).status).toBe(400);
      expect((await list(u, '?limit=101')).body.code).toBe('VALIDATION_FAILED');
    });

    it('negative: no token → 401; a user who must change the password → 403 PASSWORD_CHANGE_REQUIRED', async () => {
      expect((await t.http().get('/api/notifications')).status).toBe(401);
      const locked = await insertUser({ mustChangePassword: true });
      const res = await list(locked);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('PASSWORD_CHANGE_REQUIRED');
    });
  });

  describe('POST /api/notifications/read', () => {
    it('happy: no body → every unread row of the caller; 204 and no-store; other users untouched', async () => {
      const [u, other] = [await insertUser(), await insertUser()];
      await seed(u, at(1));
      await seed(u, at(2));
      await seed(other, at(3));
      const res = await markRead(u);
      expect(res.status).toBe(204);
      expect(res.headers['cache-control']).toBe('no-store');
      expect((await list(u)).body.unread).toBe(0);
      expect((await list(other)).body.unread).toBe(1);
    });

    it('happy: body {} → every unread row of the caller (same as no body)', async () => {
      const u = await insertUser();
      await seed(u, at(1));
      expect((await markRead(u).send({})).status).toBe(204);
      expect((await list(u)).body.unread).toBe(0);
    });

    it('happy: listed ids → only those rows get read_at', async () => {
      const u = await insertUser();
      const a = await seed(u, at(1));
      await seed(u, at(2));
      expect((await markRead(u).send({ ids: [a] })).status).toBe(204);
      const state = Object.fromEntries((await rows(u)).map((n) => [n.id, n.readAt !== null]));
      expect(Object.values(state).sort()).toEqual([false, true]);
      expect(state[a]).toBe(true);
    });

    it("negative: another user's id → 204, 0 rows changed", async () => {
      const [u, other] = [await insertUser(), await insertUser()];
      const foreign = await seed(other, at(1));
      expect((await markRead(u).send({ ids: [foreign] })).status).toBe(204);
      expect((await rows(other))[0].readAt).toBeNull();
      expect((await list(other)).body.unread).toBe(1);
    });

    it('edge: a mix of own and foreign ids → own rows read, foreign ignored; an unknown id is ignored too', async () => {
      const [u, other] = [await insertUser(), await insertUser()];
      const mine = await seed(u, at(1));
      const foreign = await seed(other, at(2));
      expect((await markRead(u).send({ ids: [mine, foreign, uuidv7()] })).status).toBe(204);
      expect((await rows(u))[0].readAt).not.toBeNull();
      expect((await rows(other))[0].readAt).toBeNull();
    });

    it('edge: a row that is already read keeps its first read time', async () => {
      const u = await insertUser();
      const first = at(30);
      const id = await seed(u, at(1), { readAt: first });
      expect((await markRead(u).send({ ids: [id] })).status).toBe(204);
      expect((await rows(u))[0].readAt).toEqual(first);
    });

    it('validation: ids [] → 400; 101 ids → 400; a non-uuid → 400; duplicates → 400; a non-array → 400; unknown field → 400', async () => {
      const u = await insertUser();
      const code = async (body: object) => (await markRead(u).send(body)).body.code;
      expect(await code({ ids: [] })).toBe('VALIDATION_FAILED');
      expect((await markRead(u).send({ ids: [] })).body.fields).toEqual([{ field: 'ids', rule: 'arraySize', params: { min: 1 } }]);
      expect(await code({ ids: Array.from({ length: 101 }, () => uuidv7()) })).toBe('VALIDATION_FAILED');
      expect(await code({ ids: ['nope'] })).toBe('VALIDATION_FAILED');
      const dup = uuidv7();
      expect(await code({ ids: [dup, dup] })).toBe('VALIDATION_FAILED');
      expect(await code({ ids: 'x' })).toBe('VALIDATION_FAILED');
      expect(await code({ all: true })).toBe('VALIDATION_FAILED');
    });

    it('edge: exactly 100 ids → 204', async () => {
      const u = await insertUser();
      expect((await markRead(u).send({ ids: Array.from({ length: 100 }, () => uuidv7()) })).status).toBe(204);
    });

    it('negative: no token → 401; must-change-password → 403', async () => {
      expect((await t.http().post('/api/notifications/read')).status).toBe(401);
      expect((await markRead(await insertUser({ mustChangePassword: true }))).status).toBe(403);
    });
  });
});
