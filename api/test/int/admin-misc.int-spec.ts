import { v7 as uuidv7 } from 'uuid';
import { dayBounds } from '../../src/admin/application/day-bounds';
import { AdminAuditEntity } from '../../src/admin/infrastructure/persistence/admin-audit.entity';
import { OutboxDeliveryEntity } from '../../src/shared/infrastructure/persistence/outbox-delivery.entity';
import { OutboxEventEntity } from '../../src/shared/infrastructure/persistence/outbox-event.entity';
import { RegistrationEntity } from '../../src/events/infrastructure/persistence/registration.entity';
import { signToken } from '../support/auth';
import { createTestApp, ik, TestApp } from '../support/create-test-app';
import { resetDb, testEm } from '../support/db';
import { addRegistration, insertEvent, insertUser, TestUser } from '../support/factories';
import { flush, restoreMaxMemory, setMaxMemory, testRedis } from '../support/redis';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const HOUR = 3600 * 1000;
const inHours = (h: number) => new Date(Date.now() + h * HOUR);

type State = 'pending' | 'delivered' | 'dead';

/** T093: dashboard, outbox deliveries and retry, audit list, health (US11; contracts/api.md §Admin, R§7, R§9, R§13, R§19 `afterAuditInsert`, FR-034). */
describe('admin misc (US11)', () => {
  let t: TestApp;
  let admin: TestUser;
  const bearer = (u: { id: string; role: 'USER' | 'ADMIN'; tokenVersion: number }) => `Bearer ${signToken(u)}`;
  const get = (path: string, as: TestUser = admin) => t.http().get(`/api${path}`).set('Authorization', bearer(as));
  const post = (path: string, o: { key?: string | null; body?: object } = {}) => {
    let req = t.http().post(`/api${path}`).set('Authorization', bearer(admin));
    if (o.key !== null) req = req.set('Idempotency-Key', o.key ?? ik());
    return o.body ? req.send(o.body) : req;
  };
  const audits = async (action?: string) =>
    (await testEm()).find(AdminAuditEntity, action ? { action: action as never } : {}, { orderBy: { id: 'asc' } });
  const deliveryRow = async (outboxId: string, consumer: string) =>
    (await testEm()).findOneOrFail(OutboxDeliveryEntity, { outboxId, consumer }, { refresh: true });
  const eventRow = async (id: string) => (await testEm()).findOneOrFail(OutboxEventEntity, id, { refresh: true });

  /** An outbox event with one delivery per entry; delivered and dead count as done (R§7). */
  async function insertOutbox(o: { type?: string; at?: Date; deliveries: Array<[string, State]> }): Promise<string> {
    const em = await testEm();
    const at = o.at ?? new Date();
    const pending = o.deliveries.filter(([, s]) => s === 'pending').length;
    const ev = em.create(OutboxEventEntity, {
      aggregateType: 'event',
      aggregateId: uuidv7(),
      type: o.type ?? 'EventCreated',
      payload: { v: 1, data: {}, meta: { correlationId: 'c', aggregateVersion: 1 } },
      occurredAt: at,
      pendingDeliveries: pending,
      doneAt: pending === 0 ? at : null,
    });
    await em.flush();
    for (const [consumer, state] of o.deliveries) {
      em.create(OutboxDeliveryEntity, {
        outboxId: ev.id,
        consumer,
        availableAt: at,
        attempts: state === 'dead' ? 8 : 0,
        lastError: state === 'dead' ? 'boom' : null,
        firstFailedAt: state === 'dead' ? at : null,
        deliveredAt: state === 'delivered' ? at : null,
        deadAt: state === 'dead' ? at : null,
      });
    }
    await em.flush();
    return ev.id;
  }

  beforeAll(async () => {
    t = await createTestApp({ auth: 'jwt', relay: false, scheduler: false });
  });
  afterAll(async () => {
    await restoreMaxMemory();
    await t?.close();
  });
  beforeEach(async () => {
    t.hooks.reset();
    Object.assign(t.probe, { failNext: 0, continueNext: 0, handled: [], logLines: [], effectError: undefined });
    await resetDb();
    await flush();
    await restoreMaxMemory();
    admin = await insertUser({ role: 'ADMIN', name: 'Root' });
  });

  describe('dashboard', () => {
    it('happy: every field of the contract', async () => {
      const org = await insertUser({ name: 'Olga' });
      const u1 = await insertUser();
      const u2 = await insertUser();
      await insertUser({ status: 'DISABLED' });
      await insertUser({ status: 'DELETED' });
      const full = await insertEvent({ createdBy: org.id, title: 'Full one', capacity: 1, startsAt: inHours(48) });
      const half = await insertEvent({ createdBy: org.id, title: 'Half', capacity: 4, startsAt: inHours(72) });
      await insertEvent({ createdBy: org.id, title: 'Cancelled', status: 'CANCELLED', startsAt: inHours(24) });
      await insertEvent({ createdBy: org.id, title: 'Past', startsAt: inHours(-24) });
      await addRegistration(full.id, u1.id, 'CONFIRMED');
      await addRegistration(full.id, u2.id, 'WAITLISTED');
      await addRegistration(half.id, u1.id, 'CONFIRMED');
      await addRegistration(half.id, u2.id, 'CONFIRMED');
      await insertOutbox({
        deliveries: [
          ['notifications', 'pending'],
          ['cache-invalidator', 'dead'],
        ],
      });
      await insertOutbox({ deliveries: [['cache-invalidator', 'delivered']] });
      const res = await get('/admin/dashboard');
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).toEqual({
        users: { total: 5, active: 4, disabled: 1 },
        events: { upcoming: 2, past: 1, cancelled: 1, full: 1, withWaitlist: 1 },
        registrations: { confirmed: 3, waitlisted: 1 },
        signupsToday: 4,
        closestToFull: [
          { id: full.id, title: 'Full one', fillRate: 1 },
          { id: half.id, title: 'Half', fillRate: 0.5 },
        ],
        outboxPending: 1,
        outboxDead: 1,
      });
    });

    it('edge: signupsToday follows `tz`: a sign-up one ms before the zone midnight is yesterday', async () => {
      const tz = 'Asia/Ho_Chi_Minh';
      const { from } = dayBounds(new Date(), tz);
      const org = await insertUser();
      const ev = await insertEvent({ createdBy: org.id, capacity: 10, startsAt: inHours(48) });
      const [a, b] = [await insertUser(), await insertUser()];
      const ra = await addRegistration(ev.id, a.id, 'CONFIRMED');
      const rb = await addRegistration(ev.id, b.id, 'CONFIRMED');
      const em = await testEm();
      await em.nativeUpdate(RegistrationEntity, { id: ra.id }, { createdAt: new Date(from.getTime() - 1) });
      await em.nativeUpdate(RegistrationEntity, { id: rb.id }, { createdAt: from });
      expect((await get(`/admin/dashboard?tz=${tz}`)).body.signupsToday).toBe(1);
      expect((await get('/admin/dashboard?tz=Etc/GMT%2B12')).body.signupsToday).toBeGreaterThanOrEqual(1);
    });

    it('edge: empty system → zeros and an empty closestToFull', async () => {
      const res = await get('/admin/dashboard');
      expect(res.body).toEqual({
        users: { total: 1, active: 1, disabled: 0 },
        events: { upcoming: 0, past: 0, cancelled: 0, full: 0, withWaitlist: 0 },
        registrations: { confirmed: 0, waitlisted: 0 },
        signupsToday: 0,
        closestToFull: [],
        outboxPending: 0,
        outboxDead: 0,
      });
    });

    it('edge: closestToFull holds at most 5 events', async () => {
      const org = await insertUser();
      for (let i = 0; i < 6; i++) await insertEvent({ createdBy: org.id, startsAt: inHours(48 + i) });
      expect((await get('/admin/dashboard')).body.closestToFull).toHaveLength(5);
    });

    it('validation: an unknown time zone → 400 on `tz`', async () => {
      const res = await get('/admin/dashboard?tz=Mars/Base');
      expect(res.status).toBe(400);
      expect(res.body.fields).toEqual([expect.objectContaining({ field: 'tz' })]);
    });
  });

  describe('deliveries list', () => {
    it('happy: items carry the contract fields; no total; pending, delivered and dead are filtered', async () => {
      const a = await insertOutbox({ type: 'EventCreated', deliveries: [['cache-invalidator', 'dead']] });
      const b = await insertOutbox({
        type: 'UserDeleted',
        deliveries: [
          ['cache-invalidator', 'delivered'],
          ['user-deletion', 'pending'],
        ],
      });
      const all = await get('/admin/outbox');
      expect(all.status).toBe(200);
      expect(all.headers['cache-control']).toBe('no-store');
      expect(all.body.nextCursor).toBeNull();
      expect(all.body.items.map((i: { outboxId: string; consumer: string }) => `${i.outboxId}:${i.consumer}`)).toEqual([
        `${b}:cache-invalidator`,
        `${b}:user-deletion`,
        `${a}:cache-invalidator`,
      ]);
      expect(all.body.items[2]).toEqual({
        outboxId: a,
        consumer: 'cache-invalidator',
        type: 'EventCreated',
        aggregateId: expect.any(String),
        occurredAt: expect.any(String),
        attempts: 8,
        lastError: 'boom',
        availableAt: expect.any(String),
        deliveredAt: null,
        deadAt: expect.any(String),
      });
      const ids = async (q: string) =>
        (await get(`/admin/outbox?${q}`)).body.items.map(
          (i: { outboxId: string; consumer: string }) => `${i.outboxId}:${i.consumer}`,
        );
      expect(await ids('status=dead')).toEqual([`${a}:cache-invalidator`]);
      expect(await ids('status=pending')).toEqual([`${b}:user-deletion`]);
      expect(await ids('status=delivered')).toEqual([`${b}:cache-invalidator`]);
      expect(await ids('consumer=user-deletion')).toEqual([`${b}:user-deletion`]);
      expect(await ids('type=EventCreated')).toEqual([`${a}:cache-invalidator`]);
      expect(await ids('type=Nope')).toEqual([]);
    });

    it('filter: from is inclusive and to exclusive on the event time', async () => {
      const t0 = new Date('2026-06-01T00:00:00Z');
      const early = await insertOutbox({
        at: new Date(t0.getTime() - 1000),
        deliveries: [['notifications', 'pending']],
      });
      const mid = await insertOutbox({ at: t0, deliveries: [['notifications', 'pending']] });
      const late = await insertOutbox({
        at: new Date(t0.getTime() + HOUR),
        deliveries: [['notifications', 'pending']],
      });
      const ids = async (q: string) =>
        (await get(`/admin/outbox?${q}`)).body.items.map((i: { outboxId: string }) => i.outboxId);
      expect(await ids(`from=${t0.toISOString()}&to=${new Date(t0.getTime() + HOUR).toISOString()}`)).toEqual([mid]);
      expect(await ids(`from=${t0.toISOString()}`)).toEqual([late, mid]);
      expect(await ids(`to=${t0.toISOString()}`)).toEqual([early]);
    });

    it('cursor: pages of 2 cover every row once, newest first, the last page has nextCursor null', async () => {
      const made: string[] = [];
      for (let i = 0; i < 3; i++)
        made.push(
          await insertOutbox({
            deliveries: [
              ['cache-invalidator', 'pending'],
              ['notifications', 'pending'],
            ],
          }),
        );
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const res: { body: { items: Array<{ outboxId: string; consumer: string }>; nextCursor: string | null } } =
          await get(`/admin/outbox?limit=2${cursor ? `&cursor=${cursor}` : ''}`);
        seen.push(...res.body.items.map((i) => `${i.outboxId}:${i.consumer}`));
        cursor = res.body.nextCursor;
        pages += 1;
      } while (cursor && pages < 10);
      expect(pages).toBe(3);
      expect(seen).toEqual([...made].reverse().flatMap((id) => [`${id}:cache-invalidator`, `${id}:notifications`]));
    });

    it('validation: bad status, date, limit and cursor → 400', async () => {
      for (const q of ['status=weird', 'from=yesterday', 'limit=101', 'limit=0', 'cursor=!!', 'cursor=e30']) {
        expect([q, (await get(`/admin/outbox?${q}`)).status]).toEqual([q, 400]);
      }
    });
  });

  describe('retry of a dead delivery', () => {
    it('happy: dead → pending again, event not done, one OUTBOX_RETRY audit row; a relay redelivers it (R§7, CT-18)', async () => {
      t.probe.failNext = 100;
      await t
        .http()
        .post(`/api/test/probe/${uuidv7()}`)
        .set('Authorization', bearer(admin))
        .set('Idempotency-Key', ik())
        .send({});
      const [ev] = await (await testEm()).find(OutboxEventEntity, {});
      await t.fastForward(ev.id, 'probe', { attempts: 7 });
      // Stopped in the finally below: a relay left running would deliver the pending rows of later tests.
      const relay = t.startRelay('relay-a');
      try {
        for (let i = 0; i < 200 && (await deliveryRow(ev.id, 'probe')).deadAt === null; i++) await sleep(25);
        expect((await deliveryRow(ev.id, 'probe')).deadAt).not.toBeNull();
        await t.drain();
        t.probe.failNext = 0;

        const res = await post(`/admin/outbox/${ev.id}/probe/retry`);
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ outboxId: ev.id, consumer: 'probe' });
        const rows = await audits('OUTBOX_RETRY');
        expect(rows).toHaveLength(1);
        expect(rows[0]).toEqual(
          expect.objectContaining({
            actorId: admin.id,
            targetType: 'outbox_delivery',
            targetId: `${ev.id}:probe`,
            before: { status: 'dead' },
            after: { status: 'pending' },
          }),
        );
        for (let i = 0; i < 200 && (await deliveryRow(ev.id, 'probe')).deliveredAt === null; i++) await sleep(25);
        const d = await deliveryRow(ev.id, 'probe');
        expect([d.deliveredAt !== null, d.deadAt, d.firstFailedAt]).toEqual([true, null, null]);
        const after = await eventRow(ev.id);
        expect([after.pendingDeliveries, after.doneAt !== null]).toEqual([0, true]);
      } finally {
        await relay.stop();
      }
    });

    it('state: the reset itself clears dead_at, attempts and first_failed_at and reopens the event (relay off)', async () => {
      const id = await insertOutbox({
        deliveries: [
          ['cache-invalidator', 'dead'],
          ['notifications', 'delivered'],
        ],
      });
      expect((await eventRow(id)).doneAt).not.toBeNull();
      expect((await post(`/admin/outbox/${id}/cache-invalidator/retry`)).status).toBe(200);
      const d = await deliveryRow(id, 'cache-invalidator');
      expect([d.deadAt, d.attempts, d.firstFailedAt, d.leaseToken]).toEqual([null, 0, null, null]);
      const ev = await eventRow(id);
      expect([ev.pendingDeliveries, ev.doneAt]).toEqual([1, null]);
    });

    it('negative: a delivery that is not dead → 409 NOT_FAILED, nothing changes, no audit row', async () => {
      const id = await insertOutbox({
        deliveries: [
          ['cache-invalidator', 'pending'],
          ['notifications', 'delivered'],
        ],
      });
      for (const consumer of ['cache-invalidator', 'notifications']) {
        const res = await post(`/admin/outbox/${id}/${consumer}/retry`);
        expect([res.status, res.body.code]).toEqual([409, 'NOT_FAILED']);
      }
      expect(await audits()).toHaveLength(0);
      expect((await eventRow(id)).pendingDeliveries).toBe(1);
    });

    it('negative: unknown delivery, unknown event and a non-numeric id → 404 NOT_FOUND', async () => {
      const id = await insertOutbox({ deliveries: [['cache-invalidator', 'dead']] });
      for (const path of [
        `/admin/outbox/${id}/nobody/retry`,
        '/admin/outbox/999999/cache-invalidator/retry',
        '/admin/outbox/abc/cache-invalidator/retry',
      ]) {
        const res = await post(path);
        expect([path, res.status, res.body.code]).toEqual([path, 404, 'NOT_FOUND']);
      }
      expect(await audits()).toHaveLength(0);
    });

    it('validation: no Idempotency-Key → 400 and the delivery stays dead', async () => {
      const id = await insertOutbox({ deliveries: [['cache-invalidator', 'dead']] });
      const res = await post(`/admin/outbox/${id}/cache-invalidator/retry`, { key: null });
      expect([res.status, res.body.code]).toEqual([400, 'IDEMPOTENCY_KEY_REQUIRED']);
      expect((await deliveryRow(id, 'cache-invalidator')).deadAt).not.toBeNull();
    });

    it('edge: the same Idempotency-Key replays the answer and writes no second audit row', async () => {
      const id = await insertOutbox({ deliveries: [['cache-invalidator', 'dead']] });
      const key = ik();
      const first = await post(`/admin/outbox/${id}/cache-invalidator/retry`, { key });
      const second = await post(`/admin/outbox/${id}/cache-invalidator/retry`, { key });
      expect([first.status, second.status]).toEqual([200, 200]);
      expect(second.headers['idempotent-replayed']).toBe('true');
      expect(await audits('OUTBOX_RETRY')).toHaveLength(1);
      expect((await eventRow(id)).pendingDeliveries).toBe(1);
    });

    it('FR-034: a failure after the audit insert (afterAuditInsert) → 500, no audit row, the delivery stays dead', async () => {
      const id = await insertOutbox({ deliveries: [['cache-invalidator', 'dead']] });
      t.hooks.failOnce('afterAuditInsert', new Error('boom after audit'));
      const res = await post(`/admin/outbox/${id}/cache-invalidator/retry`);
      expect(res.status).toBe(500);
      expect(await audits()).toHaveLength(0);
      const d = await deliveryRow(id, 'cache-invalidator');
      expect([d.deadAt !== null, d.attempts]).toEqual([true, 8]);
      const ev = await eventRow(id);
      expect([ev.pendingDeliveries, ev.doneAt !== null]).toEqual([0, true]);
    });
  });

  describe('audit list', () => {
    const insertAudit = async (o: {
      action?: string;
      actorId?: string;
      targetType?: string;
      targetId?: string | null;
      at?: Date;
      before?: object | null;
      after?: object | null;
    }) => {
      const em = await testEm();
      const row = em.create(AdminAuditEntity, {
        id: uuidv7(),
        actorId: o.actorId ?? admin.id,
        action: (o.action ?? 'USER_DISABLE') as never,
        targetType: o.targetType ?? 'user',
        targetId: o.targetId === undefined ? 'u-1' : o.targetId,
        before: o.before ?? null,
        after: o.after ?? null,
        requestId: 'req-x',
        createdAt: o.at ?? new Date(),
      });
      await em.flush();
      return row.id;
    };

    it('happy: items carry the contract fields, newest first; actorName is the actor name', async () => {
      const first = await insertAudit({ targetId: 'one', before: { status: 'ACTIVE' }, after: { status: 'DISABLED' } });
      const second = await insertAudit({ action: 'USER_ENABLE', targetId: null });
      const res = await get('/admin/audit');
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body.nextCursor).toBeNull();
      expect(res.body.items.map((i: { id: string }) => i.id)).toEqual([second, first]);
      expect(res.body.items[1]).toEqual({
        id: first,
        actorId: admin.id,
        actorName: 'Root',
        action: 'USER_DISABLE',
        targetType: 'user',
        targetId: 'one',
        before: { status: 'ACTIVE' },
        after: { status: 'DISABLED' },
        requestId: 'req-x',
        createdAt: expect.any(String),
      });
      expect(res.body.items[0].targetId).toBeNull();
    });

    it('edge: a DELETED actor shows actorName null', async () => {
      const gone = await insertUser({ role: 'ADMIN', status: 'DELETED', name: 'Deleted user' });
      await insertAudit({ actorId: gone.id });
      expect((await get('/admin/audit')).body.items[0].actorName).toBeNull();
    });

    it('filters: actorId, action, targetType, targetId, from (inclusive) and to (exclusive)', async () => {
      const other = await insertUser({ role: 'ADMIN' });
      const t0 = new Date('2026-06-01T00:00:00Z');
      const a = await insertAudit({ at: new Date(t0.getTime() - 1000), targetId: 'x' });
      const b = await insertAudit({
        at: t0,
        action: 'EVENT_CANCEL',
        targetType: 'event',
        targetId: 'ev-1',
        actorId: other.id,
      });
      const c = await insertAudit({ at: new Date(t0.getTime() + HOUR), targetId: 'x' });
      const ids = async (q: string) => (await get(`/admin/audit?${q}`)).body.items.map((i: { id: string }) => i.id);
      expect(await ids(`actorId=${other.id}`)).toEqual([b]);
      expect(await ids('action=EVENT_CANCEL')).toEqual([b]);
      expect(await ids('targetType=event')).toEqual([b]);
      expect(await ids('targetId=x')).toEqual([c, a]);
      expect(await ids(`from=${t0.toISOString()}&to=${new Date(t0.getTime() + HOUR).toISOString()}`)).toEqual([b]);
      expect(await ids(`from=${t0.toISOString()}`)).toEqual([c, b]);
      expect(await ids('action=USER_DELETE')).toEqual([]);
    });

    it('cursor: pages of 2 cover every row once, newest first', async () => {
      const made: string[] = [];
      for (let i = 0; i < 5; i++) made.push(await insertAudit({ targetId: `t${i}` }));
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const res: { body: { items: Array<{ id: string }>; nextCursor: string | null } } = await get(
          `/admin/audit?limit=2${cursor ? `&cursor=${cursor}` : ''}`,
        );
        seen.push(...res.body.items.map((i) => i.id));
        cursor = res.body.nextCursor;
        pages += 1;
      } while (cursor && pages < 10);
      expect(pages).toBe(3);
      expect(seen).toEqual([...made].reverse());
    });

    it('redaction: an admin action stores name and email as "<redacted>" and the list shows no raw value', async () => {
      const created = await t
        .http()
        .post('/api/admin/users')
        .set('Authorization', bearer(admin))
        .set('Idempotency-Key', ik())
        .send({
          name: 'Secret Person',
          email: 'secret.person@seats.test',
          role: 'USER',
          temporaryPassword: 'Temp-pass-123',
        });
      expect(created.status).toBe(201);
      const res = await get('/admin/audit?action=USER_CREATE');
      expect(res.body.items).toHaveLength(1);
      expect(res.body.items[0].after).toEqual({
        name: '<redacted>',
        email: '<redacted>',
        role: 'USER',
        status: 'ACTIVE',
      });
      expect(JSON.stringify(res.body)).not.toContain('secret.person@seats.test');
      expect(JSON.stringify(res.body)).not.toContain('Secret Person');
    });

    it('validation: bad actorId, action, date, limit and cursor → 400', async () => {
      for (const q of [
        'actorId=nope',
        'action=DROP',
        'from=x',
        'to=2026-13-40T00:00:00Z',
        'limit=101',
        'cursor=!!',
        'cursor=e30',
      ]) {
        expect([q, (await get(`/admin/audit?${q}`)).status]).toEqual([q, 400]);
      }
    });
  });

  describe('health', () => {
    const usedMemory = async (): Promise<number> =>
      Number(/used_memory:(\d+)/.exec(await testRedis().info('memory'))![1]);

    it('happy: db and redis ok, memory pct below the alarm, outbox totals and per consumer', async () => {
      await insertOutbox({
        deliveries: [
          ['notifications', 'pending'],
          ['cache-invalidator', 'dead'],
        ],
      });
      await insertOutbox({ deliveries: [['user-deletion', 'pending']] });
      const used = await usedMemory();
      await setMaxMemory(used * 10);
      const res = await get('/admin/health');
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).toEqual({
        db: 'ok',
        redis: 'ok',
        redisMemoryPct: expect.any(Number),
        redisMemoryAlarm: false,
        outboxPending: 2,
        outboxDead: 1,
        perConsumer: {
          notifications: { pending: 1, dead: 0 },
          'cache-invalidator': { pending: 0, dead: 1 },
          'user-deletion': { pending: 1, dead: 0 },
        },
      });
      expect(res.body.redisMemoryPct).toBeGreaterThan(5);
      expect(res.body.redisMemoryPct).toBeLessThan(20);
    });

    it('edge: no maxmemory (0 = unlimited) → pct 0 and no alarm', async () => {
      await setMaxMemory(0);
      const res = await get('/admin/health');
      expect([res.body.redisMemoryPct, res.body.redisMemoryAlarm]).toEqual([0, false]);
    });

    it('edge: from 80% of maxmemory the alarm flag is set', async () => {
      await setMaxMemory(Math.ceil((await usedMemory()) / 0.85));
      const res = await get('/admin/health');
      expect(res.status).toBe(200);
      expect(res.body.redisMemoryPct).toBeGreaterThanOrEqual(80);
      expect(res.body.redisMemoryAlarm).toBe(true);
    });
  });
});
