import { FakeIds, FakeOutbox, FakeUnitOfWork, FixedClock } from '../../../test/support/fakes';
import { FakeRegistrations } from '../../../test/support/fakes/events';
import { Event } from '../domain/event';
import { PromoteService } from './promote.service';

/** T076: candidates and the writes of a promotion (R§6, R§7). */
describe('PromoteService', () => {
  const clock = new FixedClock();

  it('happy: candidates = the waitlist head by seq within the row budget', async () => {
    const regs = new FakeRegistrations();
    for (const [id, seq] of [['a', 5], ['b', 2], ['c', 9]] as const) {
      regs.rows.set(id, { id, eventId: 'e1', userId: `u${id}`, status: 'WAITLISTED', seq, confirmedAt: null, cancelledAt: null });
    }
    regs.rows.set('x', { id: 'x', eventId: 'e2', userId: 'ux', status: 'WAITLISTED', seq: 1, confirmedAt: null, cancelledAt: null });
    const svc = new PromoteService(regs, new FakeOutbox(), new FakeIds());
    const got = await new FakeUnitOfWork().write((tx) => svc.candidates(tx, 'e1', 2));
    expect(got.map((r) => r.snapshot().id)).toEqual(['b', 'a', 'c']);
  });

  it('happy: apply writes rows, promotion rows with reason and freed_by, and one outbox event per change', async () => {
    const regs = new FakeRegistrations();
    const outbox = new FakeOutbox();
    const svc = new PromoteService(regs, outbox, new FakeIds());
    const e = Event.create({ id: 'e1', createdBy: 'o', title: 'T', startsAt: new Date('2026-12-21T00:00:00Z'), capacity: 3 });
    const st = { ...e.snapshot(), confirmedCount: 1, waitlistCount: 2 };
    const ev = Event.restore(st);
    const w = (id: string, seq: number) => ({
      id, eventId: 'e1', userId: `u${id}`, status: 'WAITLISTED' as const, seq, confirmedAt: null, cancelledAt: null,
    });
    const { Registration } = await import('../domain/registration');
    const out = ev.promote({
      n: 2,
      now: clock.now(),
      candidates: [
        { registration: Registration.restore(w('a', 1)), userStatus: 'DELETED' },
        { registration: Registration.restore(w('b', 2)), userStatus: 'ACTIVE' },
      ],
    });
    await new FakeUnitOfWork().write((tx) => svc.apply(tx, { event: ev, out, reason: 'SWEEPER', freedBy: null, requestId: 'sweeper' }));
    expect(regs.rows.get('a')).toMatchObject({ status: 'CANCELLED', cancelledBy: 'USER_DELETED' });
    expect(regs.rows.get('b')).toMatchObject({ status: 'CONFIRMED' });
    expect(regs.promotions).toEqual([{ id: expect.any(String), eventId: 'e1', registrationId: 'b', freedByRegistrationId: null, reason: 'SWEEPER' }]);
    expect(outbox.messages.map((m) => [m.type, m.aggregateId, m.data, m.aggregateVersion, m.correlationId])).toEqual([
      ['RegistrationCancelled', 'a', { eventId: 'e1', userId: 'ua', reason: 'USER_DELETED' }, 2, 'sweeper'],
      ['RegistrationPromoted', 'b', { eventId: 'e1', userId: 'ub' }, 2, 'sweeper'],
    ]);
  });
});
