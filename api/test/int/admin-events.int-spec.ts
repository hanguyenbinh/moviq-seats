import { v7 as uuidv7 } from 'uuid';
import { AdminAuditEntity } from '../../src/admin/infrastructure/persistence/admin-audit.entity';
import { EventEntity } from '../../src/events/infrastructure/persistence/event.entity';
import { PromotionEntity } from '../../src/events/infrastructure/persistence/promotion.entity';
import { RegistrationEntity } from '../../src/events/infrastructure/persistence/registration.entity';
import { OutboxEventEntity } from '../../src/shared/infrastructure/persistence/outbox-event.entity';
import { signToken } from '../support/auth';
import { createTestApp, ik, TestApp } from '../support/create-test-app';
import { resetDb, testEm } from '../support/db';
import { addRegistration, insertEvent, insertUser, TestUser } from '../support/factories';
import { flush } from '../support/redis';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const HOUR = 3600 * 1000;
const inHours = (h: number) => new Date(Date.now() + h * HOUR);

/** T092: the admin events and registrations routes (US11; contracts/api.md §Admin, R§5, R§6, R§12, R§13, R§19 CT-27, CT-30). */
describe('admin events (US11)', () => {
  let t: TestApp;
  let admin: TestUser;
  const bearer = (u: { id: string; role: 'USER' | 'ADMIN'; tokenVersion: number }) => `Bearer ${signToken(u)}`;
  const get = (path: string, as: TestUser = admin) => t.http().get(`/api${path}`).set('Authorization', bearer(as));
  const send = (
    method: 'post' | 'patch' | 'delete',
    path: string,
    body?: object,
    o: { key?: string | null; as?: TestUser; ifMatch?: string } = {},
  ) => {
    let req = t.http()[method](`/api${path}`).set('Authorization', bearer(o.as ?? admin));
    if (o.key !== null) req = req.set('Idempotency-Key', o.key ?? ik());
    if (o.ifMatch !== undefined) req = req.set('If-Match', o.ifMatch);
    return body === undefined ? req : req.send(body);
  };
  const audits = async (action?: string) =>
    (await testEm()).find(AdminAuditEntity, action ? { action: action as never } : {}, { orderBy: { id: 'asc' } });
  const eventRow = async (id: string) => (await testEm()).findOneOrFail(EventEntity, id);
  const regRow = async (id: string) => (await testEm()).findOneOrFail(RegistrationEntity, id);
  const outbox = async (type: string) => (await testEm()).find(OutboxEventEntity, { type }, { orderBy: { id: 'asc' } });
  const ids = (res: { body: { items: Array<{ id: string }> } }) => res.body.items.map((i) => i.id);

  beforeAll(async () => {
    t = await createTestApp({ auth: 'jwt', relay: false, scheduler: false });
  });
  afterAll(async () => t?.close());
  beforeEach(async () => {
    t.hooks.reset();
    await resetDb();
    await flush();
    admin = await insertUser({ role: 'ADMIN', name: 'Root' });
  });

  describe('list and detail', () => {
    it('happy: page of {id,title,startsAt,capacity,confirmedCount,waitlistCount,status,organizerName,fillRate}; no email', async () => {
      const org = await insertUser({ name: 'Olga', email: 'olga@seats.test' });
      const ev = await insertEvent({ createdBy: org.id, title: 'Meetup', capacity: 4, startsAt: inHours(48) });
      const u1 = await insertUser();
      const u2 = await insertUser();
      await addRegistration(ev.id, u1.id, 'CONFIRMED');
      await addRegistration(ev.id, u2.id, 'WAITLISTED');
      const res = await get('/admin/events');
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).toEqual({
        items: [
          {
            id: ev.id,
            title: 'Meetup',
            startsAt: expect.any(String),
            capacity: 4,
            confirmedCount: 1,
            waitlistCount: 1,
            status: 'upcoming',
            organizerId: org.id,
            organizerName: 'Olga',
            fillRate: 0.25,
          },
        ],
        page: 1,
        pageSize: 20,
        total: 1,
      });
      expect(JSON.stringify(res.body)).not.toContain('olga@seats.test');
    });

    it('edge: a DELETED organizer is organizerName null', async () => {
      const gone = await insertUser({ status: 'DELETED', name: 'Deleted user' });
      await insertEvent({ createdBy: gone.id });
      expect((await get('/admin/events')).body.items[0].organizerName).toBeNull();
    });

    it('filter q: the title, any case, LIKE wildcards literal; q > 100 chars → 400', async () => {
      const org = await insertUser();
      const pct = await insertEvent({ createdBy: org.id, title: 'a%b' });
      const und = await insertEvent({ createdBy: org.id, title: 'a_b' });
      const x = await insertEvent({ createdBy: org.id, title: 'axb Party' });
      const q = async (v: string) => ids(await get('/admin/events').query({ q: v })).sort();
      expect(await q('a%b')).toEqual([pct.id]);
      expect(await q('a_b')).toEqual([und.id]);
      expect(await q('AXB PAR')).toEqual([x.id]);
      expect((await get('/admin/events').query({ q: 'a'.repeat(101) })).status).toBe(400);
    });

    it('filter status: upcoming and past exclude cancelled; cancelled shows only cancelled', async () => {
      const org = await insertUser();
      const up = await insertEvent({ createdBy: org.id, startsAt: inHours(24) });
      const past = await insertEvent({ createdBy: org.id, startsAt: inHours(-24) });
      const cancelledFuture = await insertEvent({ createdBy: org.id, startsAt: inHours(24), status: 'CANCELLED' });
      const cancelledPast = await insertEvent({ createdBy: org.id, startsAt: inHours(-24), status: 'CANCELLED' });
      const s = async (v: string) => ids(await get(`/admin/events?status=${v}`)).sort();
      expect(await s('upcoming')).toEqual([up.id]);
      expect(await s('past')).toEqual([past.id]);
      expect(await s('cancelled')).toEqual([cancelledFuture.id, cancelledPast.id].sort());
      const all = await get('/admin/events?pageSize=50');
      expect(all.body.items.find((i: { id: string }) => i.id === cancelledPast.id).status).toBe('cancelled');
      expect((await get('/admin/events?status=SCHEDULED')).body.fields).toEqual([
        { field: 'status', rule: 'oneOf', params: { values: ['upcoming', 'past', 'cancelled'] } },
      ]);
    });

    it('filters from (inclusive) and to (exclusive) on the start, ISO-8601 with an offset', async () => {
      const org = await insertUser();
      const a = await insertEvent({ createdBy: org.id, startsAt: new Date('2027-03-01T00:00:00Z') });
      const b = await insertEvent({ createdBy: org.id, startsAt: new Date('2027-03-02T00:00:00Z') });
      const c = await insertEvent({ createdBy: org.id, startsAt: new Date('2027-03-03T00:00:00Z') });
      const range = async (from: string, to: string) => ids(await get('/admin/events').query({ from, to })).sort();
      expect(await range('2027-03-02T00:00:00Z', '2027-03-03T00:00:00Z')).toEqual([b.id]);
      expect(await range('2027-03-02T00:00:00Z', '2027-03-04T00:00:00Z')).toEqual([b.id, c.id].sort());
      expect(await range('2027-03-01T07:00:00+07:00', '2027-03-02T00:00:00Z')).toEqual([a.id]);
      expect((await get('/admin/events?from=2027-03-01')).status).toBe(400);
    });

    it('filters organizerId, full and hasWaitlist', async () => {
      const o1 = await insertUser();
      const o2 = await insertUser();
      const full = await insertEvent({ createdBy: o1.id, capacity: 1 });
      const open = await insertEvent({ createdBy: o2.id, capacity: 5 });
      const waiting = await insertEvent({ createdBy: o2.id, capacity: 1 });
      const [u1, u2, u3] = [await insertUser(), await insertUser(), await insertUser()];
      await addRegistration(full.id, u1.id, 'CONFIRMED');
      await addRegistration(open.id, u1.id, 'CONFIRMED');
      await addRegistration(waiting.id, u2.id, 'CONFIRMED');
      await addRegistration(waiting.id, u3.id, 'WAITLISTED');
      const q = async (qs: string) => ids(await get(`/admin/events?${qs}`)).sort();
      expect(await q(`organizerId=${o1.id}`)).toEqual([full.id]);
      expect(await q('full=true')).toEqual([full.id, waiting.id].sort());
      expect(await q('full=false')).toEqual([open.id]);
      expect(await q('hasWaitlist=true')).toEqual([waiting.id]);
      expect(await q('hasWaitlist=false')).toEqual([full.id, open.id].sort());
      expect(await q(`organizerId=${o2.id}&full=true&hasWaitlist=true`)).toEqual([waiting.id]);
      expect((await get('/admin/events?full=true&pageSize=20&page=2')).body).toMatchObject({ items: [], total: 2, page: 2 });
      expect((await get('/admin/events?organizerId=nope')).status).toBe(400);
      expect((await get('/admin/events?full=maybe')).status).toBe(400);
    });

    it('sort: startsAt | createdAt | title | fillRate, ties broken by id; a field outside the list → 400', async () => {
      const org = await insertUser();
      const a = await insertEvent({ createdBy: org.id, title: 'Same', capacity: 4, startsAt: inHours(10) });
      const b = await insertEvent({ createdBy: org.id, title: 'Same', capacity: 10, startsAt: inHours(20) });
      const c = await insertEvent({ createdBy: org.id, title: 'Zed', capacity: 2, startsAt: inHours(30) });
      const [u1, u2, u3, u4, u5] = await Promise.all([1, 2, 3, 4, 5].map(() => insertUser()));
      for (const u of [u1, u2, u3]) await addRegistration(a.id, u.id, 'CONFIRMED');
      await addRegistration(b.id, u4.id, 'CONFIRMED');
      await addRegistration(c.id, u4.id, 'CONFIRMED');
      await addRegistration(c.id, u5.id, 'CONFIRMED');
      const order = async (sort: string) => ids(await get(`/admin/events?sort=${sort}`));
      expect(await order('fillRate:desc')).toEqual([c.id, a.id, b.id]);
      expect(await order('fillRate:asc')).toEqual([b.id, a.id, c.id]);
      expect(await order('startsAt:asc')).toEqual([a.id, b.id, c.id]);
      expect(await order('startsAt:desc')).toEqual([c.id, b.id, a.id]);
      const sameTitle = [a.id, b.id].sort();
      expect((await order('title:asc')).slice(0, 2)).toEqual(sameTitle);
      expect((await order('title:desc')).slice(1)).toEqual(sameTitle);
      expect((await order('createdAt:asc')).length).toBe(3);
      expect((await get('/admin/events?sort=capacity:asc')).body.fields).toEqual([{ field: 'sort', rule: 'sort', params: {} }]);
    });

    it('full filter (decided in memory) honours every sort field and breaks ties by id', async () => {
      const org = await insertUser();
      const mk = async (title: string, startsAt: Date) => {
        const ev = await insertEvent({ createdBy: org.id, title, capacity: 1, startsAt });
        await addRegistration(ev.id, (await insertUser()).id, 'CONFIRMED');
        return ev.id;
      };
      const a = await mk('Same', inHours(30));
      const b = await mk('Same', inHours(10));
      const c = await mk('Alpha', inHours(20));
      await insertEvent({ createdBy: org.id, title: 'Not full', capacity: 9 });
      const order = async (sort: string) => ids(await get(`/admin/events?full=true&sort=${sort}`));
      const sameTitle = [a, b].sort();
      expect(await order('startsAt:asc')).toEqual([b, c, a]);
      expect(await order('startsAt:desc')).toEqual([a, c, b]);
      expect(await order('title:asc')).toEqual([c, ...sameTitle]);
      expect(await order('title:desc')).toEqual([...sameTitle, c]);
      expect((await order('createdAt:asc')).sort()).toEqual([a, b, c].sort());
      expect(await order('fillRate:asc')).toEqual([a, b, c].sort());
      expect((await get('/admin/events?full=true&sort=createdAt:desc')).body.total).toBe(3);
    });

    it('paging: sizes 20, 50, 100 only; page 1–500', async () => {
      const org = await insertUser();
      await insertEvent({ createdBy: org.id });
      for (const size of [20, 50, 100]) expect((await get(`/admin/events?pageSize=${size}`)).body).toMatchObject({ pageSize: size, total: 1 });
      expect((await get('/admin/events?pageSize=25')).status).toBe(400);
      expect((await get('/admin/events?page=501')).body.fields).toEqual([{ field: 'page', rule: 'max', params: { max: 500 } }]);
    });

    it('detail: the event with version and detailsVersion; ETag "<detailsVersion>"; unknown → 404; bad id → 400', async () => {
      const org = await insertUser({ name: 'Olga' });
      const ev = await insertEvent({ createdBy: org.id, title: 'Meetup', capacity: 3 });
      const res = await get(`/admin/events/${ev.id}`);
      expect(res.status).toBe(200);
      expect(res.headers.etag).toBe('"1"');
      expect(res.body).toMatchObject({ id: ev.id, title: 'Meetup', capacity: 3, version: 1, detailsVersion: 1, status: 'upcoming', organizerName: 'Olga', fillRate: 0 });
      expect((await get(`/admin/events/${uuidv7()}`)).body.code).toBe('NOT_FOUND');
      expect((await get('/admin/events/not-a-uuid')).status).toBe(400);
    });

    it('negative: USER → 403', async () => {
      expect((await get('/admin/events', await insertUser())).status).toBe(403);
    });
  });

  describe('create', () => {
    it('happy: 201 {id, version}; the organizer owns the event; EventCreated; audit EVENT_CREATE; no email in the answer', async () => {
      const org = await insertUser({ name: 'Olga', email: 'olga@seats.test' });
      const res = await send('post', '/admin/events', { title: ' Launch ', startsAt: inHours(48).toISOString(), capacity: 30, organizerId: org.id });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ id: expect.any(String), version: 1 });
      expect(await eventRow(res.body.id)).toMatchObject({ title: 'Launch', capacity: 30, createdBy: org.id, status: 'SCHEDULED' });
      expect((await outbox('EventCreated')).map((o) => o.aggregateId)).toEqual([res.body.id]);
      const rows = await audits('EVENT_CREATE');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ actorId: admin.id, targetType: 'event', targetId: res.body.id, after: { title: 'Launch', capacity: 30, organizerId: org.id } });
      expect(JSON.stringify(res.body)).not.toContain('olga@');
    });

    it('negative: DISABLED or DELETED organizer → 409 USER_NOT_ACTIVE; unknown → 404 NOT_FOUND; nothing written', async () => {
      const off = await insertUser({ status: 'DISABLED' });
      const gone = await insertUser({ status: 'DELETED' });
      const body = (organizerId: string) => ({ title: 'T', startsAt: inHours(48).toISOString(), capacity: 3, organizerId });
      expect((await send('post', '/admin/events', body(off.id))).body.code).toBe('USER_NOT_ACTIVE');
      expect((await send('post', '/admin/events', body(gone.id))).body.code).toBe('USER_NOT_ACTIVE');
      const unknown = await send('post', '/admin/events', body(uuidv7()));
      expect([unknown.status, unknown.body.code]).toEqual([404, 'NOT_FOUND']);
      expect(await (await testEm()).count(EventEntity)).toBe(0);
      expect(await audits('EVENT_CREATE')).toHaveLength(0);
    });

    it('validation: START_IN_PAST, bad fields, missing organizerId → 400; no Idempotency-Key → 400; USER → 403', async () => {
      const org = await insertUser();
      const ok = { title: 'T', startsAt: inHours(48).toISOString(), capacity: 3, organizerId: org.id };
      expect((await send('post', '/admin/events', { ...ok, startsAt: inHours(-1).toISOString() })).body.code).toBe('START_IN_PAST');
      expect((await send('post', '/admin/events', { ...ok, capacity: 0 })).body.code).toBe('VALIDATION_FAILED');
      const noOrg = await send('post', '/admin/events', { title: 'T', startsAt: ok.startsAt, capacity: 3 });
      expect([noOrg.status, noOrg.body.code]).toEqual([400, 'VALIDATION_FAILED']);
      expect((await send('post', '/admin/events', { ...ok, organizerId: 'nope' })).status).toBe(400);
      expect((await send('post', '/admin/events', ok, { key: null })).body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
      expect((await send('post', '/admin/events', ok, { as: await insertUser() })).status).toBe(403);
    });

    it('idempotency: the same key replays the first answer and makes one event', async () => {
      const org = await insertUser();
      const key = ik();
      const body = { title: 'T', startsAt: inHours(48).toISOString(), capacity: 3, organizerId: org.id };
      const first = await send('post', '/admin/events', body, { key });
      const second = await send('post', '/admin/events', body, { key });
      expect(second.status).toBe(201);
      expect(second.headers['idempotent-replayed']).toBe('true');
      expect(second.body).toEqual(first.body);
      expect(await (await testEm()).count(EventEntity)).toBe(1);
    });
  });

  describe('edit', () => {
    let org: TestUser;
    beforeEach(async () => {
      org = await insertUser();
    });
    const patch = (id: string, body: object, ifMatch: string | null = '"1"') => send('patch', `/admin/events/${id}`, body, { ifMatch: ifMatch ?? undefined });

    it('happy: title and start → 200 {event, promotedUserIds: [], promotedNames: []} with the new versions; EventUpdated; audit before/after', async () => {
      const ev = await insertEvent({ createdBy: org.id, title: 'Old', startsAt: inHours(48) });
      const start = inHours(72).toISOString();
      const res = await patch(ev.id, { title: ' New ', startsAt: start });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ event: { id: ev.id, title: 'New', startsAt: start, version: 2, detailsVersion: 2 }, promotedUserIds: [], promotedNames: [] });
      expect(await eventRow(ev.id)).toMatchObject({ title: 'New', version: 2, detailsVersion: 2 });
      expect((await outbox('EventUpdated')).map((o) => o.aggregateId)).toEqual([ev.id]);
      const rows = await audits('EVENT_UPDATE');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ targetId: ev.id, before: { title: 'Old', capacity: 10 }, after: { title: 'New', startsAt: start, capacity: 10 } });
    });

    it('happy: If-Match accepts "n" and W/"n"; a patch equal to the stored values changes nothing and writes no audit row', async () => {
      const ev = await insertEvent({ createdBy: org.id, title: 'Same', capacity: 10 });
      expect((await patch(ev.id, { title: 'Same' }, 'W/"1"')).status).toBe(200);
      expect(await eventRow(ev.id)).toMatchObject({ version: 1, detailsVersion: 1 });
      expect(await audits('EVENT_UPDATE')).toHaveLength(0);
    });

    it('check order 404 → 428 → 412 → 409; bad If-Match → 400', async () => {
      const ev = await insertEvent({ createdBy: org.id, capacity: 10 });
      const cancelled = await insertEvent({ createdBy: org.id, status: 'CANCELLED' });
      expect((await patch(uuidv7(), { title: 'x' }, null)).body.code).toBe('NOT_FOUND');
      const missing = await patch(ev.id, { title: 'x' }, null);
      expect([missing.status, missing.body.code]).toEqual([428, 'PRECONDITION_REQUIRED']);
      const stale = await patch(ev.id, { title: 'x' }, '"7"');
      expect([stale.status, stale.body.code]).toEqual([412, 'VERSION_CONFLICT']);
      expect((await patch(cancelled.id, { title: 'x' }, '"9"')).body.code).toBe('VERSION_CONFLICT');
      expect((await patch(cancelled.id, { title: 'x' })).body.code).toBe('EVENT_CANCELLED');
      expect((await patch(ev.id, { title: 'x' }, 'abc')).status).toBe(400);
    });

    it('validation: empty patch, bad fields, unknown field, START_IN_PAST → 400', async () => {
      const ev = await insertEvent({ createdBy: org.id });
      expect((await patch(ev.id, {})).body.fields).toEqual([{ field: 'body', rule: 'atLeastOneField', params: {} }]);
      expect((await patch(ev.id, { capacity: 0 })).body.code).toBe('VALIDATION_FAILED');
      expect((await patch(ev.id, { title: 'x', organizerId: org.id })).status).toBe(400);
      expect((await patch(ev.id, { startsAt: inHours(-2).toISOString() })).body.code).toBe('START_IN_PAST');
    });

    it('negative: a started event → EVENT_STARTED; capacity below confirmed → CAPACITY_BELOW_CONFIRMED with params.confirmed', async () => {
      const started = await insertEvent({ createdBy: org.id, startsAt: inHours(-1) });
      expect((await patch(started.id, { title: 'x' })).body.code).toBe('EVENT_STARTED');
      const ev = await insertEvent({ createdBy: org.id, capacity: 5 });
      for (let i = 0; i < 3; i++) await addRegistration(ev.id, (await insertUser()).id, 'CONFIRMED');
      const res = await patch(ev.id, { capacity: 2 });
      expect([res.status, res.body.code, res.body.params]).toEqual([409, 'CAPACITY_BELOW_CONFIRMED', { confirmed: 3 }]);
      expect((await patch(ev.id, { capacity: 3 })).status).toBe(200);
    });

    it('happy: capacity up promotes the waitlist in the same tx (CAPACITY_INCREASE, no freed_by) and names the promoted users', async () => {
      const ev = await insertEvent({ createdBy: org.id, capacity: 1 });
      const [a, b, c] = [await insertUser({ name: 'Ann' }), await insertUser({ name: 'Bob' }), await insertUser({ name: 'Cy' })];
      await addRegistration(ev.id, a.id, 'CONFIRMED');
      const wb = await addRegistration(ev.id, b.id, 'WAITLISTED');
      await addRegistration(ev.id, c.id, 'WAITLISTED');
      const res = await patch(ev.id, { capacity: 2 }, '"1"');
      expect(res.status).toBe(200);
      expect(res.body.promotedUserIds).toEqual([b.id]);
      expect(res.body.promotedNames).toEqual(['Bob']);
      expect(res.body.event).toMatchObject({ capacity: 2, confirmedCount: 2, waitlistCount: 1 });
      expect(await regRow(wb.id)).toMatchObject({ status: 'CONFIRMED' });
      const promos = await (await testEm()).find(PromotionEntity, { eventId: ev.id });
      expect(promos.map((p) => [p.registrationId, p.reason, p.freedByRegistrationId])).toEqual([[wb.id, 'CAPACITY_INCREASE', null]]);
      expect((await outbox('RegistrationPromoted')).map((o) => o.aggregateId)).toEqual([wb.id]);
    });

    it('a sign-up between GET and PATCH does not make the PATCH stale (details_version ≠ version, CT-10)', async () => {
      const ev = await insertEvent({ createdBy: org.id, capacity: 5 });
      const etag = (await get(`/admin/events/${ev.id}`)).headers.etag;
      const u = await insertUser();
      const signUp = await t.http().post(`/api/events/${ev.id}/registrations`).set('Authorization', bearer(u)).set('Idempotency-Key', ik());
      expect(signUp.status).toBe(201);
      const res = await patch(ev.id, { title: 'Still fine' }, etag);
      expect(res.status).toBe(200);
      expect(res.body.event).toMatchObject({ version: 3, detailsVersion: 2, confirmedCount: 1 });
    });

    it('idempotency: the same key replays the answer, the names are read again, no second change', async () => {
      const ev = await insertEvent({ createdBy: org.id });
      const key = ik();
      const first = await send('patch', `/admin/events/${ev.id}`, { title: 'Once' }, { key, ifMatch: '"1"' });
      const second = await send('patch', `/admin/events/${ev.id}`, { title: 'Once' }, { key, ifMatch: '"1"' });
      expect(second.headers['idempotent-replayed']).toBe('true');
      expect(second.body.event.title).toBe('Once');
      expect(second.body.promotedUserIds).toEqual(first.body.promotedUserIds);
      expect(await eventRow(ev.id)).toMatchObject({ version: 2, detailsVersion: 2 });
      expect(await audits('EVENT_UPDATE')).toHaveLength(1);
    });

    it('capacity + 120: 50 promoted in the request, the rest by the sweeper within 10 s', async () => {
      const ev = await insertEvent({ createdBy: org.id, capacity: 2 });
      const em = await testEm();
      const waiting: string[] = [];
      for (let i = 0; i < 2; i++) await addRegistration(ev.id, (await insertUser()).id, 'CONFIRMED');
      for (let i = 0; i < 120; i++) waiting.push((await insertUser()).id);
      for (const id of waiting) await addRegistration(ev.id, id, 'WAITLISTED');
      const res = await patch(ev.id, { capacity: 122 });
      expect(res.status).toBe(200);
      expect(res.body.promotedUserIds).toHaveLength(50);
      expect(res.body.promotedUserIds).toEqual(waiting.slice(0, 50));
      expect(await em.fork().findOneOrFail(EventEntity, ev.id)).toMatchObject({ capacity: 122, confirmedCount: 52, waitlistCount: 70 });

      const sched = await t.startScheduler('sweeper', { tickMs: 50, intervalMs: 200 });
      try {
        const deadline = Date.now() + 10_000;
        let e = await eventRow(ev.id);
        while (e.waitlistCount > 0 && Date.now() < deadline) {
          await sleep(100);
          e = await eventRow(ev.id);
        }
        expect(e).toMatchObject({ confirmedCount: 122, waitlistCount: 0 });
      } finally {
        await sched.stop();
      }
      const promos = await (await testEm()).find(PromotionEntity, { eventId: ev.id });
      expect(promos).toHaveLength(120);
      expect(promos.filter((p) => p.reason === 'CAPACITY_INCREASE')).toHaveLength(50);
      expect(promos.filter((p) => p.reason === 'SWEEPER')).toHaveLength(70);
    }, 60_000);

    it('negative: USER → 403', async () => {
      const ev = await insertEvent({ createdBy: org.id });
      expect((await send('patch', `/admin/events/${ev.id}`, { title: 'x' }, { as: await insertUser(), ifMatch: '"1"' })).status).toBe(403);
    });
  });

  describe('cancel', () => {
    let org: TestUser;
    beforeEach(async () => {
      org = await insertUser();
    });

    it('happy: 200 {id, version}; every active row CANCELLED by EVENT_CANCELLED; one RegistrationCancelled per row; EventCancelled; audit', async () => {
      const ev = await insertEvent({ createdBy: org.id, capacity: 1 });
      const [a, b, c] = [await insertUser(), await insertUser(), await insertUser()];
      const ra = await addRegistration(ev.id, a.id, 'CONFIRMED');
      const rb = await addRegistration(ev.id, b.id, 'WAITLISTED');
      const rc = await addRegistration(ev.id, c.id, 'CANCELLED');
      const res = await send('post', `/admin/events/${ev.id}/cancel`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ id: ev.id, version: 2 });
      expect(await eventRow(ev.id)).toMatchObject({ status: 'CANCELLED', confirmedCount: 0, waitlistCount: 0, version: 2, detailsVersion: 2 });
      expect(await regRow(ra.id)).toMatchObject({ status: 'CANCELLED', cancelledBy: 'EVENT_CANCELLED' });
      expect(await regRow(rb.id)).toMatchObject({ status: 'CANCELLED', cancelledBy: 'EVENT_CANCELLED' });
      expect(await regRow(rc.id)).toMatchObject({ cancelledBy: 'SELF' });
      const cancelled = await outbox('RegistrationCancelled');
      expect(cancelled.map((o) => o.aggregateId).sort()).toEqual([ra.id, rb.id].sort());
      expect(cancelled.every((o) => o.payload.data.reason === 'EVENT_CANCELLED' && o.payload.data.eventId === ev.id)).toBe(true);
      expect((await outbox('EventCancelled')).map((o) => o.aggregateId)).toEqual([ev.id]);
      const rows = await audits('EVENT_CANCEL');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ targetId: ev.id, before: { status: 'SCHEDULED', confirmed: 1, waitlisted: 1 }, after: { status: 'CANCELLED' } });
    });

    it('negative: a started event → 409 EVENT_STARTED; a cancelled event, also a past one → 409 EVENT_CANCELLED; unknown → 404', async () => {
      const started = await insertEvent({ createdBy: org.id, startsAt: inHours(-1) });
      const cancelledPast = await insertEvent({ createdBy: org.id, startsAt: inHours(-5), status: 'CANCELLED' });
      const started409 = await send('post', `/admin/events/${started.id}/cancel`);
      expect([started409.status, started409.body.code]).toEqual([409, 'EVENT_STARTED']);
      expect((await send('post', `/admin/events/${cancelledPast.id}/cancel`)).body.code).toBe('EVENT_CANCELLED');
      expect((await send('post', `/admin/events/${uuidv7()}/cancel`)).body.code).toBe('NOT_FOUND');
      expect(await audits('EVENT_CANCEL')).toHaveLength(0);
    });

    it('idempotency: a retry with the same key replays 200 and cancels once', async () => {
      const ev = await insertEvent({ createdBy: org.id });
      const key = ik();
      await send('post', `/admin/events/${ev.id}/cancel`, undefined, { key });
      const again = await send('post', `/admin/events/${ev.id}/cancel`, undefined, { key });
      expect([again.status, again.headers['idempotent-replayed']]).toEqual([200, 'true']);
      expect(await audits('EVENT_CANCEL')).toHaveLength(1);
    });
  });

  describe('bulk cancel', () => {
    it('happy: {results} per id; a cancelled event → EVENT_CANCELLED, a started one → EVENT_STARTED, unknown → NOT_FOUND; one audit row per cancelled item', async () => {
      const org = await insertUser();
      const ok = await insertEvent({ createdBy: org.id });
      const cancelled = await insertEvent({ createdBy: org.id, status: 'CANCELLED' });
      const started = await insertEvent({ createdBy: org.id, startsAt: inHours(-1) });
      const unknown = uuidv7();
      const res = await send('post', '/admin/events/bulk-cancel', { ids: [ok.id, cancelled.id, started.id, unknown] });
      expect(res.status).toBe(200);
      const byId = new Map<string, { ok: boolean; code?: string }>(res.body.results.map((r: { id: string; ok: boolean; code?: string }) => [r.id, r]));
      expect(byId.get(ok.id)).toEqual({ id: ok.id, ok: true });
      expect(byId.get(cancelled.id)).toEqual({ id: cancelled.id, ok: false, code: 'EVENT_CANCELLED' });
      expect(byId.get(started.id)).toEqual({ id: started.id, ok: false, code: 'EVENT_STARTED' });
      expect(byId.get(unknown)).toEqual({ id: unknown, ok: false, code: 'NOT_FOUND' });
      expect((await eventRow(ok.id)).status).toBe('CANCELLED');
      expect((await audits('EVENT_CANCEL')).map((a) => a.targetId)).toEqual([ok.id]);
    });

    it('idempotency: the same key replays; the same key with other ids → 422; bounds 1–50 unique uuids → 400', async () => {
      const org = await insertUser();
      const a = await insertEvent({ createdBy: org.id });
      const b = await insertEvent({ createdBy: org.id });
      const key = ik();
      const first = await send('post', '/admin/events/bulk-cancel', { ids: [a.id] }, { key });
      const replay = await send('post', '/admin/events/bulk-cancel', { ids: [a.id] }, { key });
      expect(replay.headers['idempotent-replayed']).toBe('true');
      expect(replay.body).toEqual(first.body);
      const other = await send('post', '/admin/events/bulk-cancel', { ids: [b.id] }, { key });
      expect([other.status, other.body.code]).toEqual([422, 'IDEMPOTENCY_KEY_MISMATCH']);
      expect((await send('post', '/admin/events/bulk-cancel', { ids: [] })).status).toBe(400);
      expect((await send('post', '/admin/events/bulk-cancel', { ids: Array.from({ length: 51 }, () => uuidv7()) })).status).toBe(400);
      expect((await send('post', '/admin/events/bulk-cancel', { ids: [a.id, a.id] })).status).toBe(400);
      expect((await send('post', '/admin/events/bulk-cancel', { ids: ['nope'] })).status).toBe(400);
      expect((await send('post', '/admin/events/bulk-cancel', { ids: [a.id] }, { as: await insertUser() })).status).toBe(403);
    });
  });

  describe('registrations of an event', () => {
    it('list: {id,userId,name,email,status,position?,createdAt} in seq order; q on name or email; status filter; deleted user name null', async () => {
      const org = await insertUser();
      const ev = await insertEvent({ createdBy: org.id, capacity: 1 });
      const lan = await insertUser({ name: 'Lan', email: 'lan@seats.test' });
      const bob = await insertUser({ name: 'Bob', email: 'bob@seats.test' });
      const gone = await insertUser({ name: 'Deleted user', email: 'deleted+x@invalid', status: 'DELETED' });
      const r1 = await addRegistration(ev.id, lan.id, 'CONFIRMED');
      const r2 = await addRegistration(ev.id, bob.id, 'WAITLISTED');
      const r3 = await addRegistration(ev.id, gone.id, 'WAITLISTED');
      const all = await get(`/admin/events/${ev.id}/registrations`);
      expect(all.body).toMatchObject({ page: 1, pageSize: 20, total: 3 });
      expect(all.body.items).toEqual([
        { id: r1.id, userId: lan.id, name: 'Lan', email: 'lan@seats.test', status: 'CONFIRMED', createdAt: expect.any(String) },
        { id: r2.id, userId: bob.id, name: 'Bob', email: 'bob@seats.test', status: 'WAITLISTED', position: 1, createdAt: expect.any(String) },
        { id: r3.id, userId: gone.id, name: null, deleted: true, email: 'deleted+x@invalid', status: 'WAITLISTED', position: 2, createdAt: expect.any(String) },
      ]);
      expect(ids(await get(`/admin/events/${ev.id}/registrations`).query({ q: 'LAN@' }))).toEqual([r1.id]);
      expect(ids(await get(`/admin/events/${ev.id}/registrations`).query({ q: 'bo' }))).toEqual([r2.id]);
      expect(ids(await get(`/admin/events/${ev.id}/registrations?status=WAITLISTED`))).toEqual([r2.id, r3.id]);
      expect(ids(await get(`/admin/events/${ev.id}/registrations?status=WAITLISTED&q=bob`))).toEqual([r2.id]);
      expect((await get(`/admin/events/${ev.id}/registrations?status=BAD`)).status).toBe(400);
      expect((await get(`/admin/events/${ev.id}/registrations`).query({ q: 'a'.repeat(101) })).status).toBe(400);
      expect((await get(`/admin/events/${ev.id}/registrations?pageSize=20&page=2`)).body).toMatchObject({ items: [], total: 3, page: 2 });
      expect((await get(`/admin/events/${uuidv7()}/registrations`)).body.code).toBe('NOT_FOUND');
    });

    describe('add', () => {
      it('happy: 201 {id,status,position?,version}; RegistrationConfirmed or Waitlisted; audit REGISTRATION_ADD; counters', async () => {
        const org = await insertUser();
        const ev = await insertEvent({ createdBy: org.id, capacity: 1 });
        const a = await insertUser({ email: 'a@seats.test' });
        const b = await insertUser();
        const first = await send('post', `/admin/events/${ev.id}/registrations`, { userId: a.id });
        expect(first.status).toBe(201);
        expect(first.body).toEqual({ id: expect.any(String), status: 'CONFIRMED', version: 2 });
        const second = await send('post', `/admin/events/${ev.id}/registrations`, { userId: b.id });
        expect(second.body).toEqual({ id: expect.any(String), status: 'WAITLISTED', position: 1, version: 3 });
        expect(JSON.stringify([first.body, second.body])).not.toContain('a@seats.test');
        expect(await eventRow(ev.id)).toMatchObject({ confirmedCount: 1, waitlistCount: 1, version: 3 });
        expect((await outbox('RegistrationConfirmed')).map((o) => o.aggregateId)).toEqual([first.body.id]);
        expect((await outbox('RegistrationWaitlisted')).map((o) => o.aggregateId)).toEqual([second.body.id]);
        const rows = await audits('REGISTRATION_ADD');
        expect(rows.map((r) => [r.targetId, r.after])).toEqual([
          [first.body.id, { eventId: ev.id, userId: a.id, status: 'CONFIRMED' }],
          [second.body.id, { eventId: ev.id, userId: b.id, status: 'WAITLISTED' }],
        ]);
      });

      it('negative: DISABLED or DELETED user → 409 USER_NOT_ACTIVE; an active spot → 409 ALREADY_SIGNED_UP; unknown user or event → 404', async () => {
        const org = await insertUser();
        const ev = await insertEvent({ createdBy: org.id, capacity: 5 });
        const off = await insertUser({ status: 'DISABLED' });
        const gone = await insertUser({ status: 'DELETED' });
        const u = await insertUser();
        const add = (userId: string, eventId = ev.id) => send('post', `/admin/events/${eventId}/registrations`, { userId });
        expect((await add(off.id)).body.code).toBe('USER_NOT_ACTIVE');
        expect((await add(gone.id)).body.code).toBe('USER_NOT_ACTIVE');
        expect((await add(u.id)).status).toBe(201);
        const again = await add(u.id);
        expect([again.status, again.body.code]).toEqual([409, 'ALREADY_SIGNED_UP']);
        const ghost = await add(uuidv7());
        expect([ghost.status, ghost.body.code]).toEqual([404, 'NOT_FOUND']);
        expect((await add(u.id, uuidv7())).body.code).toBe('NOT_FOUND');
        expect(await (await testEm()).count(RegistrationEntity)).toBe(1);
        expect(await audits('REGISTRATION_ADD')).toHaveLength(1);
      });

      it('negative: a started event → EVENT_STARTED; a cancelled one → EVENT_CANCELLED; bad body → 400; no key → 400; USER → 403', async () => {
        const org = await insertUser();
        const u = await insertUser();
        const started = await insertEvent({ createdBy: org.id, startsAt: inHours(-1) });
        const cancelled = await insertEvent({ createdBy: org.id, status: 'CANCELLED' });
        const live = await insertEvent({ createdBy: org.id });
        expect((await send('post', `/admin/events/${started.id}/registrations`, { userId: u.id })).body.code).toBe('EVENT_STARTED');
        expect((await send('post', `/admin/events/${cancelled.id}/registrations`, { userId: u.id })).body.code).toBe('EVENT_CANCELLED');
        expect((await send('post', `/admin/events/${live.id}/registrations`, {})).status).toBe(400);
        expect((await send('post', `/admin/events/${live.id}/registrations`, { userId: 'nope' })).status).toBe(400);
        expect((await send('post', `/admin/events/${live.id}/registrations`, { userId: u.id }, { key: null })).body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
        expect((await send('post', `/admin/events/${live.id}/registrations`, { userId: u.id }, { as: await insertUser() })).status).toBe(403);
      });

      it('idempotency: a retry with the same key replays 201 and adds once', async () => {
        const org = await insertUser();
        const ev = await insertEvent({ createdBy: org.id });
        const u = await insertUser();
        const key = ik();
        const first = await send('post', `/admin/events/${ev.id}/registrations`, { userId: u.id }, { key });
        const again = await send('post', `/admin/events/${ev.id}/registrations`, { userId: u.id }, { key });
        expect([again.status, again.headers['idempotent-replayed'], again.body.id]).toEqual([201, 'true', first.body.id]);
        expect(await (await testEm()).count(RegistrationEntity)).toBe(1);
      });

      it('CT-27: the target deleted by another admin between the read and the lock → 409 USER_NOT_ACTIVE; no CONFIRMED DELETED user', async () => {
        const org = await insertUser();
        const ev = await insertEvent({ createdBy: org.id, capacity: 5 });
        const target = await insertUser();
        const second = await insertUser({ role: 'ADMIN' });
        const pause = t.hooks.pause('afterTargetRead');
        const adding = send('post', `/admin/events/${ev.id}/registrations`, { userId: target.id }).then((r) => r);
        await pause.reached;
        const del = await send('delete', `/admin/users/${target.id}`, undefined, { as: second });
        expect(del.status).toBe(202);
        pause.release();
        const res = await adding;
        expect([res.status, res.body.code]).toEqual([409, 'USER_NOT_ACTIVE']);
        const em = await testEm();
        expect(await em.count(RegistrationEntity, { userId: target.id })).toBe(0);
        expect(await eventRow(ev.id)).toMatchObject({ confirmedCount: 0, version: 1 });
      });
    });

    describe('remove', () => {
      it('happy: 200 {promotedUserId, version}; ADMIN cancel; the waitlist head promoted with ADMIN_REMOVE; audit REGISTRATION_REMOVE', async () => {
        const org = await insertUser();
        const ev = await insertEvent({ createdBy: org.id, capacity: 1 });
        const [a, b] = [await insertUser(), await insertUser()];
        const ra = await addRegistration(ev.id, a.id, 'CONFIRMED');
        const rb = await addRegistration(ev.id, b.id, 'WAITLISTED');
        const res = await send('delete', `/admin/events/${ev.id}/registrations/${ra.id}`);
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ promotedUserId: b.id, version: 2 });
        expect(await regRow(ra.id)).toMatchObject({ status: 'CANCELLED', cancelledBy: 'ADMIN', cancelledByUserId: admin.id });
        expect(await regRow(rb.id)).toMatchObject({ status: 'CONFIRMED' });
        const promos = await (await testEm()).find(PromotionEntity, { eventId: ev.id });
        expect(promos.map((p) => [p.registrationId, p.reason, p.freedByRegistrationId])).toEqual([[rb.id, 'ADMIN_REMOVE', ra.id]]);
        expect((await outbox('RegistrationCancelled'))[0].payload.data).toEqual({ eventId: ev.id, userId: a.id, reason: 'ADMIN' });
        const rows = await audits('REGISTRATION_REMOVE');
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ targetId: ra.id, before: { eventId: ev.id, userId: a.id, status: 'CONFIRMED' }, after: { status: 'CANCELLED' } });
      });

      it("negative: another event's registration id → 404 NOT_FOUND (scoped to the path event); a cancelled row → 404 NOT_SIGNED_UP; started → 409 EVENT_STARTED", async () => {
        const org = await insertUser();
        const ev = await insertEvent({ createdBy: org.id });
        const other = await insertEvent({ createdBy: org.id });
        const started = await insertEvent({ createdBy: org.id, startsAt: inHours(-1) });
        const u = await insertUser();
        const foreign = await addRegistration(other.id, u.id, 'CONFIRMED');
        const gone = await addRegistration(ev.id, u.id, 'CANCELLED');
        const em = await testEm();
        const old = em.create(RegistrationEntity, { id: uuidv7(), eventId: started.id, userId: u.id, status: 'CONFIRMED', seq: 1, confirmedAt: new Date() });
        await em.flush();
        const wrong = await send('delete', `/admin/events/${ev.id}/registrations/${foreign.id}`);
        expect([wrong.status, wrong.body.code]).toEqual([404, 'NOT_FOUND']);
        expect((await regRow(foreign.id)).status).toBe('CONFIRMED');
        const cancelled = await send('delete', `/admin/events/${ev.id}/registrations/${gone.id}`);
        expect([cancelled.status, cancelled.body.code]).toEqual([404, 'NOT_SIGNED_UP']);
        const late = await send('delete', `/admin/events/${started.id}/registrations/${old.id}`);
        expect([late.status, late.body.code]).toEqual([409, 'EVENT_STARTED']);
        expect((await send('delete', `/admin/events/${ev.id}/registrations/${uuidv7()}`)).body.code).toBe('NOT_FOUND');
        expect((await send('delete', `/admin/events/${ev.id}/registrations/${gone.id}`, undefined, { as: await insertUser() })).status).toBe(403);
        expect(await audits('REGISTRATION_REMOVE')).toHaveLength(0);
      });
    });

    describe('bulk remove', () => {
      it('CT-30: CONFIRMED, CANCELLED and other-event rows → ok, NOT_SIGNED_UP, NOT_FOUND; one audit row per removed item', async () => {
        const org = await insertUser();
        const ev = await insertEvent({ createdBy: org.id, capacity: 5 });
        const other = await insertEvent({ createdBy: org.id });
        const [a, b, c] = [await insertUser(), await insertUser(), await insertUser()];
        const confirmed = await addRegistration(ev.id, a.id, 'CONFIRMED');
        const cancelled = await addRegistration(ev.id, b.id, 'CANCELLED');
        const foreign = await addRegistration(other.id, c.id, 'CONFIRMED');
        const res = await send('post', `/admin/events/${ev.id}/registrations/bulk-remove`, { registrationIds: [confirmed.id, cancelled.id, foreign.id] });
        expect(res.status).toBe(200);
        const byId = new Map<string, unknown>(res.body.results.map((r: { id: string }) => [r.id, r]));
        expect(byId.get(confirmed.id)).toEqual({ id: confirmed.id, ok: true });
        expect(byId.get(cancelled.id)).toEqual({ id: cancelled.id, ok: false, code: 'NOT_SIGNED_UP' });
        expect(byId.get(foreign.id)).toEqual({ id: foreign.id, ok: false, code: 'NOT_FOUND' });
        expect((await regRow(foreign.id)).status).toBe('CONFIRMED');
        expect((await audits('REGISTRATION_REMOVE')).map((r) => r.targetId)).toEqual([confirmed.id]);
      });

      it('an event cancelled or started → each item answers that event code; unknown event → 404; bounds 1–100 → 400', async () => {
        const org = await insertUser();
        const u = await insertUser();
        const cancelled = await insertEvent({ createdBy: org.id, status: 'CANCELLED' });
        const rc = await addRegistration(cancelled.id, u.id, 'CANCELLED');
        const started = await insertEvent({ createdBy: org.id, startsAt: inHours(-1) });
        const em = await testEm();
        const rs = em.create(RegistrationEntity, { id: uuidv7(), eventId: started.id, userId: u.id, status: 'CONFIRMED', seq: 1, confirmedAt: new Date() });
        await em.flush();
        const a = await send('post', `/admin/events/${cancelled.id}/registrations/bulk-remove`, { registrationIds: [rc.id] });
        expect(a.body.results).toEqual([{ id: rc.id, ok: false, code: 'EVENT_CANCELLED' }]);
        const b = await send('post', `/admin/events/${started.id}/registrations/bulk-remove`, { registrationIds: [rs.id] });
        expect(b.body.results).toEqual([{ id: rs.id, ok: false, code: 'EVENT_STARTED' }]);
        const unknown = await send('post', `/admin/events/${uuidv7()}/registrations/bulk-remove`, { registrationIds: [rs.id] });
        expect([unknown.status, unknown.body.code]).toEqual([404, 'NOT_FOUND']);
        const path = `/admin/events/${started.id}/registrations/bulk-remove`;
        expect((await send('post', path, { registrationIds: [] })).status).toBe(400);
        expect((await send('post', path, { registrationIds: Array.from({ length: 101 }, () => uuidv7()) })).status).toBe(400);
        expect((await send('post', path, { registrationIds: [rs.id] }, { as: await insertUser() })).status).toBe(403);
      });

      it('idempotency: the same key on another event with the same ids is another request, not a replay', async () => {
        const org = await insertUser();
        const e1 = await insertEvent({ createdBy: org.id });
        const e2 = await insertEvent({ createdBy: org.id });
        const reg = await addRegistration(e1.id, (await insertUser()).id, 'CONFIRMED');
        const key = ik();
        const first = await send('post', `/admin/events/${e1.id}/registrations/bulk-remove`, { registrationIds: [reg.id] }, { key });
        expect(first.body.results).toEqual([{ id: reg.id, ok: true }]);
        const replay = await send('post', `/admin/events/${e1.id}/registrations/bulk-remove`, { registrationIds: [reg.id] }, { key });
        expect(replay.headers['idempotent-replayed']).toBe('true');
        const other = await send('post', `/admin/events/${e2.id}/registrations/bulk-remove`, { registrationIds: [reg.id] }, { key });
        expect(other.status).toBe(422);
      });
    });
  });

  describe('promotions (FR-032)', () => {
    it('history of the event, newest first, {registrationId, name, reason, createdAt}, paged; unknown event → 404', async () => {
      const org = await insertUser();
      const ev = await insertEvent({ createdBy: org.id, capacity: 1 });
      const [a, b, c] = [await insertUser({ name: 'Ann' }), await insertUser({ name: 'Bob' }), await insertUser({ name: 'Cy' })];
      await addRegistration(ev.id, a.id, 'CONFIRMED');
      const rb = await addRegistration(ev.id, b.id, 'WAITLISTED');
      const rc = await addRegistration(ev.id, c.id, 'WAITLISTED');
      const em = await testEm();
      em.create(PromotionEntity, { id: uuidv7(), eventId: ev.id, registrationId: rb.id, freedByRegistrationId: null, reason: 'SWEEPER', createdAt: new Date('2026-12-01T00:00:00Z') });
      em.create(PromotionEntity, { id: uuidv7(), eventId: ev.id, registrationId: rc.id, freedByRegistrationId: null, reason: 'CAPACITY_INCREASE', createdAt: new Date('2026-12-02T00:00:00Z') });
      await em.flush();
      const res = await get(`/admin/events/${ev.id}/promotions`);
      expect(res.body).toEqual({
        items: [
          { registrationId: rc.id, name: 'Cy', reason: 'CAPACITY_INCREASE', createdAt: '2026-12-02T00:00:00.000Z' },
          { registrationId: rb.id, name: 'Bob', reason: 'SWEEPER', createdAt: '2026-12-01T00:00:00.000Z' },
        ],
        page: 1,
        pageSize: 20,
        total: 2,
      });
      expect((await get(`/admin/events/${ev.id}/promotions?pageSize=20&page=2`)).body).toMatchObject({ items: [], total: 2 });
      expect((await get(`/admin/events/${ev.id}/promotions?pageSize=7`)).status).toBe(400);
      expect((await get(`/admin/events/${uuidv7()}/promotions`)).body.code).toBe('NOT_FOUND');
      expect((await get(`/admin/events/${ev.id}/promotions`, await insertUser())).status).toBe(403);
    });
  });

  describe('CSV export', () => {
    const csv = (path: string, as: TestUser = admin) =>
      t
        .http()
        .get(`/api${path}`)
        .set('Authorization', bearer(as))
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks).toString('utf8')));
        });
    const text = (res: { body: unknown }) => res.body as string;

    it('events: BOM, header row, escaped cells, derived status and fill rate, #END,<rows>; one EXPORT audit row; filters apply', async () => {
      const org = await insertUser({ name: 'Olga' });
      const a = await insertEvent({ createdBy: org.id, title: '=SUM(1,2)', capacity: 4, startsAt: inHours(24) });
      await insertEvent({ createdBy: org.id, title: 'Past, "old"', capacity: 2, startsAt: inHours(-24) });
      await addRegistration(a.id, (await insertUser()).id, 'CONFIRMED');
      const res = await csv('/admin/events/export.csv?sort=startsAt:desc');
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
      expect(res.headers['cache-control']).toBe('no-store');
      const lines = text(res).split('\r\n');
      expect(lines[0]).toBe('\uFEFFID,Title,Starts at,Capacity,Confirmed,Waitlist,Status,Organizer,Fill rate');
      expect(lines[1]).toContain(`,"'=SUM(1,2)",`);
      expect(lines[1]).toContain(',4,1,0,upcoming,Olga,0.25');
      expect(lines[2]).toContain(',"Past, ""old""",');
      expect(lines.slice(-2)).toEqual(['#END,2', '']);
      const rows = await audits('EXPORT');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ actorId: admin.id, targetType: 'events', targetId: null, after: { sort: 'startsAt:desc', lang: 'en' } });
      const past = await csv('/admin/events/export.csv?status=past');
      expect(text(past).split('\r\n').slice(-2)).toEqual(['#END,1', '']);
    });

    it('events: the fillRate sort and the full filter reach the export; lang other than en | vi → 400; USER → 403; no row for a refused request', async () => {
      const org = await insertUser();
      const full = await insertEvent({ createdBy: org.id, title: 'Full', capacity: 1 });
      await insertEvent({ createdBy: org.id, title: 'Empty', capacity: 3 });
      await addRegistration(full.id, (await insertUser()).id, 'CONFIRMED');
      const res = await csv('/admin/events/export.csv?full=true&sort=fillRate:desc');
      expect(text(res).split('\r\n').slice(-2)).toEqual(['#END,1', '']);
      expect(text(res)).toContain(',Full,');
      expect((await csv('/admin/events/export.csv?lang=fr')).status).toBe(400);
      expect((await csv('/admin/events/export.csv', await insertUser())).status).toBe(403);
      expect(await audits('EXPORT')).toHaveLength(1);
    });

    it('events: full=true with a startsAt:asc sort reuses one in-memory list for the probe and the batches', async () => {
      const org = await insertUser();
      const full = await insertEvent({ createdBy: org.id, title: 'Full', capacity: 1, startsAt: inHours(5) });
      await insertEvent({ createdBy: org.id, title: 'Empty', capacity: 3 });
      await addRegistration(full.id, (await insertUser()).id, 'CONFIRMED');
      const res = await csv('/admin/events/export.csv?full=true&sort=startsAt:asc');
      expect(text(res).split('\r\n').slice(-2)).toEqual(['#END,1', '']);
      expect(text(res)).toContain(',Full,');
      expect(text(res)).not.toContain(',Empty,');
    });

    it('registrations: header row, name and email, deleted label, filters; EXPORT audit on the event with the search text redacted', async () => {
      const org = await insertUser();
      const ev = await insertEvent({ createdBy: org.id, capacity: 1 });
      const lan = await insertUser({ name: 'Lan', email: 'lan@seats.test' });
      const gone = await insertUser({ name: 'Deleted user', email: 'deleted+x@invalid', status: 'DELETED' });
      const r1 = await addRegistration(ev.id, lan.id, 'CONFIRMED');
      await addRegistration(ev.id, gone.id, 'WAITLISTED');
      const res = await csv(`/admin/events/${ev.id}/registrations/export.csv`);
      expect(res.status).toBe(200);
      const lines = text(res).split('\r\n');
      expect(lines[0]).toBe('\uFEFFID,User ID,Name,Email,Status,Created at');
      expect(lines[1]).toContain(`${r1.id},${lan.id},Lan,lan@seats.test,CONFIRMED,`);
      expect(lines[2]).toContain(`,Deleted user,deleted+x@invalid,WAITLISTED,`);
      expect(lines.slice(-2)).toEqual(['#END,2', '']);
      const filtered = await csv(`/admin/events/${ev.id}/registrations/export.csv?status=CONFIRMED&q=lan`);
      expect(text(filtered).split('\r\n').slice(-2)).toEqual(['#END,1', '']);
      const rows = await audits('EXPORT');
      expect(rows[1]).toMatchObject({ targetType: 'event', targetId: ev.id, after: { filters: { q: '<redacted>', status: 'CONFIRMED' }, lang: 'en' } });
    });

    it('registrations: unknown event → 404 before any byte and no audit row; USER → 403', async () => {
      const res = await csv(`/admin/events/${uuidv7()}/registrations/export.csv`);
      expect(res.status).toBe(404);
      const ev = await insertEvent({ createdBy: (await insertUser()).id });
      expect((await csv(`/admin/events/${ev.id}/registrations/export.csv`, await insertUser())).status).toBe(403);
      expect(await audits('EXPORT')).toHaveLength(0);
    });
  });
});
