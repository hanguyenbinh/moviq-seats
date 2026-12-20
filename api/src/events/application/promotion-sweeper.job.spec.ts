import { FakeCache, FakeIds, FakeOutbox, FakeUnitOfWork, FixedClock } from '../../../test/support/fakes';
import { FakeEvents, FakeRegistrations } from '../../../test/support/fakes/events';
import { Event } from '../domain/event';
import { PromoteService } from './promote.service';
import { PromotionSweeperJob } from './promotion-sweeper.job';

/** T076: promotion sweeper (R§6, R§7: every 10 s, promote(50) per event, own tx per event). */
describe('PromotionSweeperJob', () => {
  let events: FakeEvents;
  let regs: FakeRegistrations;
  let outbox: FakeOutbox;
  let cache: FakeCache;
  let uow: FakeUnitOfWork;
  let job: PromotionSweeperJob;
  const clock = new FixedClock();

  const seedEvent = (id: string, o: { capacity: number; confirmed: number; waiting: number; startsAt?: Date }) => {
    const e = Event.create({ id, createdBy: 'o', title: id, startsAt: o.startsAt ?? new Date('2026-12-21T00:00:00Z'), capacity: o.capacity });
    events.rows.set(id, { ...e.snapshot(), confirmedCount: o.confirmed, waitlistCount: o.waiting, nextSeq: o.waiting + 1 });
    for (let i = 1; i <= o.waiting; i++) {
      const uid = `${id}-u${i}`;
      regs.rows.set(`${id}-w${i}`, { id: `${id}-w${i}`, eventId: id, userId: uid, status: 'WAITLISTED', seq: i, confirmedAt: null, cancelledAt: null });
      uow.users.set(uid, { id: uid, role: 'USER', status: 'ACTIVE', tokenVersion: 1 });
    }
  };

  beforeEach(() => {
    events = new FakeEvents();
    uow = new FakeUnitOfWork();
    regs = new FakeRegistrations(uow.lockLog);
    outbox = new FakeOutbox();
    cache = new FakeCache();
    job = new PromotionSweeperJob(uow, events, new PromoteService(regs, outbox, new FakeIds()), cache, clock);
  });

  it('happy: name and interval are the scheduler contract (10 s)', () => {
    expect(job.name).toBe('promotion-sweeper');
    expect(job.intervalMs).toBe(10_000);
  });

  it('happy: an event with free seats and a waitlist → promoted with reason SWEEPER, freed_by null; one tx per event; floors raised', async () => {
    seedEvent('e1', { capacity: 3, confirmed: 1, waiting: 3 });
    seedEvent('e2', { capacity: 1, confirmed: 0, waiting: 1 });
    await job.run(new AbortController().signal);
    expect(uow.commits).toBe(2);
    expect(regs.promotions.map((p) => [p.registrationId, p.reason, p.freedByRegistrationId])).toEqual([
      ['e1-w1', 'SWEEPER', null],
      ['e1-w2', 'SWEEPER', null],
      ['e2-w1', 'SWEEPER', null],
    ]);
    expect(events.rows.get('e1')).toMatchObject({ confirmedCount: 3, waitlistCount: 1 });
    expect(uow.lockLog.slice(0, 3)).toEqual(['events:e1', 'candidates:e1:52', 'users:e1-u1,e1-u2,e1-u3']);
    expect(cache.store.get('event:e1')?.floor).toBe(2);
  });

  it('edge: an event fixed meanwhile (re-checked under its lock) is skipped without writes', async () => {
    seedEvent('e1', { capacity: 3, confirmed: 1, waiting: 2 });
    const realLock = uow.write.bind(uow);
    uow.write = async (fn) => {
      events.rows.set('e1', { ...events.rows.get('e1')!, waitlistCount: 0 });
      return realLock(fn);
    };
    await job.run(new AbortController().signal);
    expect(regs.promotions).toEqual([]);
    expect(outbox.messages).toEqual([]);
    expect(uow.lockedUsers).toEqual([]);
  });

  it('negative: an aborted signal (lease lost) stops before the next event', async () => {
    seedEvent('e1', { capacity: 2, confirmed: 0, waiting: 1 });
    seedEvent('e2', { capacity: 2, confirmed: 0, waiting: 1 });
    const ac = new AbortController();
    const realLock = uow.write.bind(uow);
    uow.write = async (fn) => {
      const r = await realLock(fn);
      ac.abort();
      return r;
    };
    await job.run(ac.signal);
    expect(uow.commits).toBe(1);
  });

  it('negative: started events and full events are not candidates', async () => {
    seedEvent('past', { capacity: 2, confirmed: 0, waiting: 1, startsAt: new Date('2026-12-01T00:00:00Z') });
    seedEvent('full', { capacity: 1, confirmed: 1, waiting: 1 });
    await job.run(new AbortController().signal);
    expect(uow.commits).toBe(0);
  });

  it('edge: a counter that says "waiting" with no waitlisted row → nothing written, version unchanged', async () => {
    seedEvent('e1', { capacity: 2, confirmed: 0, waiting: 1 });
    regs.rows.delete('e1-w1');
    await job.run(new AbortController().signal);
    expect(events.rows.get('e1')).toMatchObject({ version: 1, waitlistCount: 1 });
    expect(outbox.messages).toEqual([]);
  });

  it('edge: a candidate whose user row is missing is handled as DELETED (cancelled, not promoted)', async () => {
    seedEvent('e1', { capacity: 2, confirmed: 0, waiting: 2 });
    uow.users.delete('e1-u1');
    await job.run(new AbortController().signal);
    expect(regs.rows.get('e1-w1')).toMatchObject({ status: 'CANCELLED', cancelledBy: 'USER_DELETED' });
    expect(regs.rows.get('e1-w2')).toMatchObject({ status: 'CONFIRMED' });
  });
});
