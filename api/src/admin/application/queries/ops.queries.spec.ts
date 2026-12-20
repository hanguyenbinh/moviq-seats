import { FakeOpsReads, FakeRedisMemory } from '../../../../test/support/fakes/admin';
import { FakeUnitOfWork, FixedClock } from '../../../../test/support/fakes';
import { DashboardEventRow, DeliveryRow, AuditListRow } from '../ops-reads';
import { DashboardQuery } from './dashboard.query';
import { HealthQuery } from './health.query';
import { ListAuditQuery } from './list-audit.query';
import { ListDeliveriesQuery } from './list-deliveries.query';

const ev = (id: string, o: Partial<DashboardEventRow> = {}): DashboardEventRow => ({
  id,
  title: `T ${id}`,
  startsAt: new Date('2026-12-25T10:00:00Z'),
  capacity: 10,
  confirmedCount: 0,
  waitlistCount: 0,
  status: 'SCHEDULED',
  ...o,
});

const delivery = (n: number, o: Partial<DeliveryRow> = {}): DeliveryRow => ({
  outboxId: String(n),
  consumer: 'cache-invalidator',
  type: 'EventCreated',
  aggregateId: 'a1',
  occurredAt: new Date('2026-12-19T09:00:00Z'),
  attempts: 0,
  lastError: null,
  availableAt: new Date('2026-12-19T09:00:01Z'),
  deliveredAt: null,
  deadAt: null,
  ...o,
});

const auditRow = (id: string, o: Partial<AuditListRow> = {}): AuditListRow => ({
  id,
  actorId: 'a1',
  actorName: 'Root',
  action: 'USER_DISABLE',
  targetType: 'user',
  targetId: 'u1',
  before: { status: 'ACTIVE' },
  after: { status: 'DISABLED' },
  requestId: 'r1',
  createdAt: new Date('2026-12-19T09:30:00Z'),
  ...o,
});

/** T101: dashboard, deliveries, audit and health queries (contracts/api.md §Admin; R§7, R§9, R§13). */
describe('admin ops queries', () => {
  const uow = new FakeUnitOfWork();
  const clock = new FixedClock(); // 2026-12-19T10:00:00Z
  let reads: FakeOpsReads;
  beforeEach(() => {
    reads = new FakeOpsReads();
  });

  describe('DashboardQuery', () => {
    it('happy: every field of the contract', async () => {
      reads.users = { active: 5, disabled: 2 };
      reads.regs = { confirmed: 7, waitlisted: 3 };
      reads.signups = 4;
      reads.counts = { pending: 6, dead: 1, perConsumer: {} };
      reads.events = [
        ev('up-full', { capacity: 2, confirmedCount: 2, waitlistCount: 1 }),
        ev('up-half', { capacity: 4, confirmedCount: 2 }),
        ev('past', { startsAt: new Date('2026-12-19T09:59:59Z'), capacity: 2, confirmedCount: 2 }),
        ev('cancelled', { status: 'CANCELLED', startsAt: new Date('2026-12-30T00:00:00Z') }),
      ];
      const res = await new DashboardQuery(uow, reads, clock).execute('UTC');
      expect(res).toEqual({
        users: { total: 7, active: 5, disabled: 2 },
        events: { upcoming: 2, past: 1, cancelled: 1, full: 2, withWaitlist: 1 },
        registrations: { confirmed: 7, waitlisted: 3 },
        signupsToday: 4,
        closestToFull: [
          { id: 'up-full', title: 'T up-full', fillRate: 1 },
          { id: 'up-half', title: 'T up-half', fillRate: 0.5 },
        ],
        outboxPending: 6,
        outboxDead: 1,
      });
    });

    it('edge: closestToFull = top 5 upcoming by fillRate desc, id asc; past and cancelled never', async () => {
      reads.events = [
        ...[0, 1, 2, 3, 4, 5].map((i) => ev(`e${i}`, { capacity: 10, confirmedCount: i })),
        ev('tie-b', { capacity: 10, confirmedCount: 3 }),
        ev('tie-a', { capacity: 10, confirmedCount: 3 }),
        ev('gone', { status: 'CANCELLED', capacity: 1, confirmedCount: 1 }),
        ev('old', { startsAt: new Date('2026-12-01T00:00:00Z'), capacity: 1, confirmedCount: 1 }),
      ];
      const res = await new DashboardQuery(uow, reads, clock).execute('UTC');
      expect(res.closestToFull.map((e) => e.id)).toEqual(['e5', 'e4', 'e3', 'tie-a', 'tie-b']);
    });

    it('edge: an event starting exactly now is past; signups are counted over the caller zone day', async () => {
      reads.events = [ev('now', { startsAt: clock.now() })];
      const res = await new DashboardQuery(uow, reads, clock).execute('Asia/Ho_Chi_Minh');
      expect(res.events).toEqual({ upcoming: 0, past: 1, cancelled: 0, full: 0, withWaitlist: 0 });
      expect(reads.signupRanges.map((r) => [r.from.toISOString(), r.to.toISOString()])).toEqual([
        ['2026-12-18T17:00:00.000Z', '2026-12-19T17:00:00.000Z'],
      ]);
    });

    it('edge: empty database → zeros and an empty list', async () => {
      expect(await new DashboardQuery(uow, reads, clock).execute('UTC')).toEqual({
        users: { total: 0, active: 0, disabled: 0 },
        events: { upcoming: 0, past: 0, cancelled: 0, full: 0, withWaitlist: 0 },
        registrations: { confirmed: 0, waitlisted: 0 },
        signupsToday: 0,
        closestToFull: [],
        outboxPending: 0,
        outboxDead: 0,
      });
    });
  });

  describe('ListDeliveriesQuery', () => {
    it('happy: items carry the contract fields as ISO strings; no next key when the page is not full', async () => {
      reads.deliveryRows = [delivery(5, { deadAt: new Date('2026-12-19T09:10:00Z'), attempts: 8, lastError: 'boom' })];
      const res = await new ListDeliveriesQuery(uow, reads).execute({ filters: {}, limit: 50 });
      expect(res).toEqual({
        items: [
          {
            outboxId: '5',
            consumer: 'cache-invalidator',
            type: 'EventCreated',
            aggregateId: 'a1',
            occurredAt: '2026-12-19T09:00:00.000Z',
            attempts: 8,
            lastError: 'boom',
            availableAt: '2026-12-19T09:00:01.000Z',
            deliveredAt: null,
            deadAt: '2026-12-19T09:10:00.000Z',
          },
        ],
        next: null,
      });
    });

    it('edge: asks for limit + 1 rows; a full page returns limit items and the key of the last one', async () => {
      reads.deliveryRows = [delivery(9), delivery(8), delivery(7)];
      const res = await new ListDeliveriesQuery(uow, reads).execute({ filters: { status: 'dead' }, after: { outboxId: '10', consumer: 'x' }, limit: 2 });
      expect(reads.deliveryCalls).toEqual([{ filters: { status: 'dead' }, after: { outboxId: '10', consumer: 'x' }, limit: 3 }]);
      expect(res.items.map((i) => i.outboxId)).toEqual(['9', '8']);
      expect(res.next).toEqual({ outboxId: '8', consumer: 'cache-invalidator' });
    });

    it('edge: exactly limit rows → no next', async () => {
      reads.deliveryRows = [delivery(2), delivery(1)];
      expect((await new ListDeliveriesQuery(uow, reads).execute({ filters: {}, limit: 2 })).next).toBeNull();
    });
  });

  describe('ListAuditQuery', () => {
    it('happy: items carry the contract fields; ISO createdAt; stored (redacted) values pass through', async () => {
      reads.auditRows = [auditRow('b', { before: { name: '<redacted>' }, after: null, targetId: null })];
      const res = await new ListAuditQuery(uow, reads).execute({ filters: { action: 'USER_DISABLE' }, limit: 50 });
      expect(res).toEqual({
        items: [
          {
            id: 'b',
            actorId: 'a1',
            actorName: 'Root',
            action: 'USER_DISABLE',
            targetType: 'user',
            targetId: null,
            before: { name: '<redacted>' },
            after: null,
            requestId: 'r1',
            createdAt: '2026-12-19T09:30:00.000Z',
          },
        ],
        next: null,
      });
      expect(reads.auditCalls[0].filters).toEqual({ action: 'USER_DISABLE' });
    });

    it('edge: limit + 1 rows → next key is the id of the last returned row; a deleted actor stays null', async () => {
      reads.auditRows = [auditRow('c'), auditRow('b', { actorName: null }), auditRow('a')];
      const res = await new ListAuditQuery(uow, reads).execute({ filters: {}, after: { id: 'd' }, limit: 2 });
      expect(reads.auditCalls[0]).toEqual({ filters: {}, after: { id: 'd' }, limit: 3 });
      expect(res.items.map((i) => [i.id, i.actorName])).toEqual([['c', 'Root'], ['b', null]]);
      expect(res.next).toEqual({ id: 'b' });
    });
  });

  describe('HealthQuery', () => {
    const consumers = ['notifications', 'cache-invalidator'];
    const query = (redis: FakeRedisMemory) => new HealthQuery(uow, reads, redis, consumers);

    it('happy: db and redis ok, memory pct with one decimal, outbox totals and per consumer', async () => {
      reads.counts = { pending: 3, dead: 1, perConsumer: { notifications: { pending: 3, dead: 0 }, 'cache-invalidator': { pending: 0, dead: 1 } } };
      const res = await query(new FakeRedisMemory(50_000_000, 256_000_000)).execute();
      expect(reads.countCalls).toEqual([['notifications', 'cache-invalidator']]);
      expect(res).toEqual({
        db: 'ok',
        redis: 'ok',
        redisMemoryPct: 19.5,
        redisMemoryAlarm: false,
        outboxPending: 3,
        outboxDead: 1,
        perConsumer: reads.counts.perConsumer,
      });
    });

    it('edge: alarm from exactly 80%, not at 79.9%', async () => {
      expect((await query(new FakeRedisMemory(80, 100)).execute()).redisMemoryAlarm).toBe(true);
      expect((await query(new FakeRedisMemory(799, 1000)).execute()).redisMemoryAlarm).toBe(false);
      expect((await query(new FakeRedisMemory(799, 1000)).execute()).redisMemoryPct).toBe(79.9);
    });

    it('edge: no maxmemory configured → 0%, no alarm', async () => {
      const res = await query(new FakeRedisMemory(10_000, 0)).execute();
      expect([res.redisMemoryPct, res.redisMemoryAlarm]).toEqual([0, false]);
    });

    it('negative: Redis down → redis down, pct null, no alarm; the rest still answers', async () => {
      const res = await query(new FakeRedisMemory(0, 0, new Error('ECONNREFUSED'))).execute();
      expect([res.db, res.redis, res.redisMemoryPct, res.redisMemoryAlarm]).toEqual(['ok', 'down', null, false]);
    });

    it('negative: DB down → db down, outbox numbers null, perConsumer empty; Redis still reported', async () => {
      reads.countError = new Error('connection terminated');
      const res = await query(new FakeRedisMemory(10, 100)).execute();
      expect(res).toEqual({
        db: 'down',
        redis: 'ok',
        redisMemoryPct: 10,
        redisMemoryAlarm: false,
        outboxPending: null,
        outboxDead: null,
        perConsumer: {},
      });
    });
  });
});
