import { AdminEventsWorld } from '../../../../test/support/fakes/admin';
import { DomainError } from '../../../shared/domain/domain-error';
import { CancelEventUseCase } from './cancel-event.use-case';

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return (e as DomainError).code;
  }
  return 'none';
};

/** T089: POST /admin/events/:id/cancel (R§6 cancel event, R§7: one RegistrationCancelled per row). */
describe('CancelEventUseCase', () => {
  let w: AdminEventsWorld;
  let useCase: CancelEventUseCase;
  const run = (id = 'e1') => w.uow.write((tx) => useCase.execute(tx, { id, actor: w.actor, requestId: 'req-1' }));

  beforeEach(() => {
    w = new AdminEventsWorld();
    useCase = new CancelEventUseCase(w.uow, w.events, w.regs, w.outbox, w.audit, w.cache, w.clock);
    w.event('e1', { confirmedCount: 2, waitlistCount: 1, nextSeq: 5 });
    w.reg('r1', 'u1', 'CONFIRMED', 1);
    w.reg('r2', 'u2', 'CONFIRMED', 2);
    w.reg('w1', 'u3', 'WAITLISTED', 3);
    w.reg('c1', 'u4', 'CANCELLED', 4);
  });

  it('happy: event CANCELLED, counters 0, every active row CANCELLED by EVENT_CANCELLED, an old CANCELLED row untouched', async () => {
    expect(await run()).toEqual({ id: 'e1', version: 6 });
    expect(w.events.rows.get('e1')).toMatchObject({
      status: 'CANCELLED',
      cancelledAt: w.clock.now(),
      confirmedCount: 0,
      waitlistCount: 0,
      version: 6,
      detailsVersion: 4,
    });
    for (const id of ['r1', 'r2', 'w1']) {
      expect(w.regs.rows.get(id)).toMatchObject({ status: 'CANCELLED', cancelledBy: 'EVENT_CANCELLED', cancelledAt: w.clock.now() });
    }
    expect(w.regs.rows.get('c1')).toMatchObject({ status: 'CANCELLED', cancelledAt: null });
  });

  it('happy: EventCancelled and one RegistrationCancelled {reason: EVENT_CANCELLED} per cancelled row, all at the new version', async () => {
    await run();
    expect(w.outbox.messages.map((m) => [m.type, m.aggregateId, m.data, m.aggregateVersion, m.correlationId])).toEqual([
      ['EventCancelled', 'e1', {}, 6, 'req-1'],
      ['RegistrationCancelled', 'r1', { eventId: 'e1', userId: 'u1', reason: 'EVENT_CANCELLED' }, 6, 'req-1'],
      ['RegistrationCancelled', 'r2', { eventId: 'e1', userId: 'u2', reason: 'EVENT_CANCELLED' }, 6, 'req-1'],
      ['RegistrationCancelled', 'w1', { eventId: 'e1', userId: 'u3', reason: 'EVENT_CANCELLED' }, 6, 'req-1'],
    ]);
  });

  it('happy: audit EVENT_CANCEL with the counters it had; floor and events:gen after commit; lock order event → actor only', async () => {
    await run();
    expect(w.auditRepo.rows).toEqual([
      expect.objectContaining({
        action: 'EVENT_CANCEL',
        targetType: 'event',
        targetId: 'e1',
        before: { status: 'SCHEDULED', confirmed: 2, waitlisted: 1 },
        after: { status: 'CANCELLED' },
      }),
    ]);
    expect(w.cache.store.get('event:e1')?.floor).toBe(6);
    expect(w.cache.counters.get('events:gen')).toBe(1);
    expect(w.uow.lockLog).toEqual(['events:e1', 'users:a1']);
  });

  it('edge: an event with no active rows is cancelled with only the EventCancelled outbox event', async () => {
    w.event('e2', { confirmedCount: 0 });
    await run('e2');
    expect(w.outbox.types()).toEqual(['EventCancelled']);
  });

  it('negative: unknown → NOT_FOUND; already cancelled (also a past one) → EVENT_CANCELLED; started → EVENT_STARTED; no user lock, no writes', async () => {
    expect(await codeOf(run('nope'))).toBe('NOT_FOUND');
    w.event('past', { status: 'CANCELLED', startsAt: new Date('2026-12-18T10:00:00Z') });
    expect(await codeOf(run('past'))).toBe('EVENT_CANCELLED');
    w.event('started', { startsAt: new Date('2026-12-19T10:00:00Z') });
    expect(await codeOf(run('started'))).toBe('EVENT_STARTED');
    expect(w.uow.lockedUsers).toEqual([]);
    expect([w.outbox.messages.length, w.auditRepo.rows.length]).toEqual([0, 0]);
    expect(w.regs.rows.get('r1')?.status).toBe('CONFIRMED');
  });

  it('negative: the actor is re-checked under the lock → UNAUTHENTICATED before any registration is written', async () => {
    w.user('a1', { status: 'DISABLED', role: 'ADMIN' });
    expect(await codeOf(run())).toBe('UNAUTHENTICATED');
    expect(w.regs.rows.get('r1')?.status).toBe('CONFIRMED');
    expect(w.events.rows.get('e1')?.status).toBe('SCHEDULED');
  });
});
