import { FakeCache, FakeIds, FakeOutbox, FakeUnitOfWork, FixedClock } from '../../../test/support/fakes';
import { FakeEvents, FakeRegistrations } from '../../../test/support/fakes/events';
import { NO_HOOKS } from '../../shared/application/hooks';
import { Event } from '../domain/event';
import { CancelRegistrationUseCase } from './cancel-registration.use-case';
import { FreeSeatService } from './free-seat.service';
import { PromoteService } from './promote.service';
import { SignUpUseCase } from './sign-up.use-case';

/** Review finding A5: "started" is checked on the write (R§6): the clock is read again after the user lock wait. */
describe('start time passes while the user lock is awaited', () => {
  const user = { id: 'u1', tokenVersion: 1 };
  let events: FakeEvents;
  let regs: FakeRegistrations;
  let outbox: FakeOutbox;
  let uow: FakeUnitOfWork;
  let clock: FixedClock;

  beforeEach(() => {
    events = new FakeEvents();
    uow = new FakeUnitOfWork();
    regs = new FakeRegistrations(uow.lockLog);
    outbox = new FakeOutbox();
    clock = new FixedClock(new Date('2026-12-20T09:59:59.000Z'));
    uow.users.set('u1', { id: 'u1', role: 'USER', status: 'ACTIVE', tokenVersion: 1 });
    const e = Event.create({ id: 'e1', createdBy: 'org', title: 'Meetup', startsAt: new Date('2026-12-20T10:00:00Z'), capacity: 2 });
    events.rows.set('e1', { ...e.snapshot(), confirmedCount: 1, waitlistCount: 0, nextSeq: 2, version: 5 });
    regs.rows.set('r1', { id: 'r1', eventId: 'e1', userId: 'u1', status: 'CONFIRMED', seq: 1, confirmedAt: clock.now(), cancelledAt: null });
    // The start passes while the batch of user locks waits.
    const write = uow.write.bind(uow);
    uow.write = ((fn: Parameters<typeof write>[0]) =>
      write((tx) => {
        const lock = tx.lockUserSet;
        tx.lockUserSet = async (ids, mode) => {
          const r = await lock(ids, mode);
          clock.advance(5_000);
          return r;
        };
        return fn(tx);
      })) as typeof uow.write;
  });

  it('sign-up: start passes during the wait → EVENT_STARTED, nothing written', async () => {
    regs.rows.delete('r1');
    events.rows.set('e1', { ...events.rows.get('e1')!, confirmedCount: 0 });
    const useCase = new SignUpUseCase(events, regs, outbox, new FakeCache(), new FakeIds(), clock);
    await expect(uow.write((tx) => useCase.execute(tx, { eventId: 'e1', user, requestId: 'q' }))).rejects.toMatchObject({ code: 'EVENT_STARTED' });
    expect(regs.rows.size).toBe(0);
    expect(events.rows.get('e1')).toMatchObject({ confirmedCount: 0, version: 5 });
    expect(outbox.messages).toEqual([]);
  });

  it('cancel: start passes during the wait → EVENT_STARTED, nothing written', async () => {
    const useCase = new CancelRegistrationUseCase(
      new FreeSeatService(events, regs, new PromoteService(regs, outbox, new FakeIds()), outbox, new FakeCache(), clock, NO_HOOKS),
    );
    await expect(uow.write((tx) => useCase.execute(tx, { eventId: 'e1', user, requestId: 'q' }))).rejects.toMatchObject({ code: 'EVENT_STARTED' });
    expect(regs.rows.get('r1')).toMatchObject({ status: 'CONFIRMED' });
    expect(events.rows.get('e1')).toMatchObject({ confirmedCount: 1, version: 5 });
    expect(outbox.messages).toEqual([]);
  });
});
