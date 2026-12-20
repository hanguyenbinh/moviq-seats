import { FakeCache, FakeIds, FakeOutbox, FakeUnitOfWork, FixedClock } from '../../../test/support/fakes';
import { FakeEvents, FakeRegistrations } from '../../../test/support/fakes/events';
import { Event } from '../domain/event';
import { PromoteService } from './promote.service';
import { PromotionSweeperJob } from './promotion-sweeper.job';

/** Review finding A4: one event's failing tx must not stop the others (R§7: own tx per event). */
describe('PromotionSweeperJob: per-event isolation', () => {
  const setup = () => {
    const events = new FakeEvents();
    const uow = new FakeUnitOfWork();
    const regs = new FakeRegistrations(uow.lockLog);
    for (const id of ['e1', 'e2']) {
      const e = Event.create({ id, createdBy: 'o', title: id, startsAt: new Date('2026-12-21T00:00:00Z'), capacity: 1 });
      events.rows.set(id, { ...e.snapshot(), confirmedCount: 0, waitlistCount: 1, nextSeq: 2 });
      regs.rows.set(`${id}-w1`, { id: `${id}-w1`, eventId: id, userId: `${id}-u1`, status: 'WAITLISTED', seq: 1, confirmedAt: null, cancelledAt: null });
      uow.users.set(`${id}-u1`, { id: `${id}-u1`, role: 'USER', status: 'ACTIVE', tokenVersion: 1 });
    }
    const errors: Array<[string, unknown]> = [];
    const job = new PromotionSweeperJob(uow, events, new PromoteService(regs, new FakeOutbox(), new FakeIds()), new FakeCache(), new FixedClock(), (id, err) =>
      errors.push([id, err]),
    );
    return { job, uow, regs, errors };
  };

  it('negative: the first event\'s tx throws → the next event is still promoted, run() resolves, the error is reported', async () => {
    const { job, uow, regs, errors } = setup();
    const write = uow.write.bind(uow);
    let calls = 0;
    uow.write = (async (fn: never) => {
      if (++calls === 1) throw new Error('boom');
      return write(fn);
    }) as typeof uow.write;
    await expect(job.run(new AbortController().signal)).resolves.toBeUndefined();
    expect(regs.promotions.map((p) => p.registrationId)).toHaveLength(1);
    expect(errors).toHaveLength(1);
    expect(errors[0][1]).toEqual(new Error('boom'));
  });

  it('edge: when the abort signal is set, the error is rethrown and the loop stops', async () => {
    const { job, uow } = setup();
    const ac = new AbortController();
    uow.write = (async () => {
      ac.abort();
      throw new Error('aborted');
    }) as typeof uow.write;
    await expect(job.run(ac.signal)).rejects.toThrow('aborted');
  });
});
