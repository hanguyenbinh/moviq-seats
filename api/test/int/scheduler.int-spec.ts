import { MikroORM } from '@mikro-orm/postgresql';
import { v7 as uuidv7 } from 'uuid';
import { JobRegistry, ORM_WRITE } from '../../src/app.module';
import { TOKENS } from '../../src/shared/tokens';
import { Scheduler } from '../../src/worker/scheduler';
import { NotificationEntity } from '../../src/notifications/infrastructure/persistence/notification.entity';
import { IdempotencyKeyEntity } from '../../src/shared/infrastructure/persistence/idempotency-key.entity';
import { JobLeaseEntity } from '../../src/shared/infrastructure/persistence/job-lease.entity';
import { createTestApp, TestApp } from '../support/create-test-app';
import { resetDb, testEm } from '../support/db';
import { insertUser } from '../support/factories';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const DAY = 24 * 3600 * 1000;
const FAST = { tickMs: 50, leaseMs: 1000, renewMs: 200, intervalMs: 200 };

/** T021: scheduler with `job_lease` rows (R§7, R§20). The spec starts its own schedulers. */
describe('scheduler', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp({ relay: false, scheduler: false });
  });
  afterAll(async () => t?.close());
  beforeEach(async () => {
    await resetDb();
    Object.assign(t.probe, { jobRuns: [], jobDurationMs: 0 });
  });

  const overlaps = (runs: TestApp['probe']['jobRuns']) => {
    const done = runs.filter((r) => r.end !== undefined).sort((a, b) => a.start - b.start);
    return done.some((r, i) => i > 0 && r.start < done[i - 1].end!);
  };

  it('happy: two schedulers → probe-job never runs twice at once and runs again after release (CT-24 part)', async () => {
    t.probe.jobDurationMs = 150;
    const a = await t.startScheduler('sched-a', FAST);
    const b = await t.startScheduler('sched-b', FAST);
    await sleep(2500);
    await a.stop();
    await b.stop();
    const runs = t.probe.jobRuns.filter((r) => r.end !== undefined);
    expect(runs.length).toBeGreaterThanOrEqual(3);
    expect(overlaps(runs)).toBe(false);
    const lease = await (await testEm()).findOneOrFail(JobLeaseEntity, { job: 'probe-job' });
    expect(lease.expiresAt.getTime()).toBeLessThanOrEqual(Date.now());
  }, 10000);

  it('edge: stop() while start() is still inserting lease rows → no tick timer is left behind and no job runs (round 3 finding)', async () => {
    const spy = jest.spyOn(global, 'setInterval');
    const timers: NodeJS.Timeout[] = [];
    spy.mockImplementation(((fn: () => void, ms?: number) => {
      const h = (jest.requireActual('timers') as typeof import('timers')).setInterval(fn, ms);
      timers.push(h);
      return h;
    }) as typeof setInterval);
    try {
      const s = new Scheduler(t.app.get<MikroORM>(ORM_WRITE), [t.app.get(JobRegistry).jobsFor(() => 'early')[0]], 'early', FAST, t.app.get(TOKENS.clock));
      const starting = s.start();
      await s.stop();
      await starting;
      expect(timers).toHaveLength(0);
    } finally {
      timers.forEach((h) => clearInterval(h));
      spy.mockRestore();
    }
  });

  it('edge: a run longer than its interval is not started twice by one scheduler (running flag)', async () => {
    t.probe.jobDurationMs = 700;
    const a = await t.startScheduler('sched-a', FAST);
    await sleep(1600);
    await a.stop();
    expect(overlaps(t.probe.jobRuns)).toBe(false);
    expect(t.probe.jobRuns.filter((r) => r.instance === 'sched-a').length).toBeLessThanOrEqual(3);
  }, 10000);

  it('edge: a lease taken over mid-run → the first run renewal fails and it stops (abort)', async () => {
    t.probe.jobDurationMs = 5000;
    const a = await t.startScheduler('sched-a', FAST);
    const deadline = Date.now() + 2000;
    while (t.probe.jobRuns.length === 0 && Date.now() < deadline) await sleep(20);
    expect(t.probe.jobRuns[0]?.instance).toBe('sched-a');
    await (await testEm()).nativeUpdate(JobLeaseEntity, { job: 'probe-job' }, { expiresAt: new Date(Date.now() - 1000) });
    const b = await t.startScheduler('sched-b', FAST);
    await sleep(800);
    const first = t.probe.jobRuns[0];
    expect(first.aborted).toBe(true);
    expect(first.end! - first.start).toBeLessThan(2000);
    expect(t.probe.jobRuns.some((r) => r.instance === 'sched-b')).toBe(true);
    await a.stop();
    await b.stop();
  }, 10000);

  it('happy: idempotency cleanup removes expired rows without a live lease, keeps the others', async () => {
    const em = await testEm();
    const row = (key: string, expiresAt: Date, lockedUntil: Date) =>
      em.create(IdempotencyKeyEntity, {
        userId: uuidv7(),
        key,
        method: 'POST',
        route: '/x',
        requestHash: 'h',
        status: 'IN_PROGRESS',
        leaseToken: uuidv7(),
        lockedUntil,
        expiresAt,
      });
    const past = new Date(Date.now() - 60000);
    row('expired', past, past);
    row('expired-live-lease', past, new Date(Date.now() + 60000));
    row('fresh', new Date(Date.now() + DAY), past);
    await em.flush();
    const a = await t.startScheduler('sched-a', FAST);
    await sleep(800);
    await a.stop();
    const keys = (await (await testEm()).find(IdempotencyKeyEntity, {}, { orderBy: { key: 'asc' } })).map((r) => r.key);
    expect(keys).toEqual(['expired-live-lease', 'fresh']);
  }, 10000);

  it('edge: notification retention removes rows older than 90 days only', async () => {
    const user = (await insertUser()).id;
    const em = await testEm();
    const n = (age: number) =>
      em.create(NotificationEntity, {
        id: uuidv7(),
        userId: user,
        kind: 'CONFIRMED',
        messageKey: 'notifications.confirmed',
        params: {},
        occurredAt: new Date(Date.now() - age),
        createdAt: new Date(Date.now() - age),
      });
    const old = n(91 * DAY);
    const edge = n(89 * DAY);
    const fresh = n(0);
    await em.flush();
    const a = await t.startScheduler('sched-a', FAST);
    await sleep(800);
    await a.stop();
    const ids = (await (await testEm()).find(NotificationEntity, {})).map((r) => r.id).sort();
    expect(ids).toEqual([edge.id, fresh.id].sort());
    expect(ids).not.toContain(old.id);
  }, 10000);
});
