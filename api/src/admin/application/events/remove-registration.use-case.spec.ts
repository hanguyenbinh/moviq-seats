import { AdminEventsWorld } from '../../../../test/support/fakes/admin';
import { DomainError } from '../../../shared/domain/domain-error';
import { RemoveRegistrationUseCase } from './remove-registration.use-case';

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return (e as DomainError).code;
  }
  return 'none';
};

/** T089: DELETE /admin/events/:id/registrations/:registrationId (R§6 admin remove: "free a seat" by ADMIN). */
describe('RemoveRegistrationUseCase', () => {
  let w: AdminEventsWorld;
  let useCase: RemoveRegistrationUseCase;
  const run = (registrationId: string, eventId = 'e1') =>
    w.uow.write((tx) => useCase.execute(tx, { eventId, registrationId, actor: w.actor, requestId: 'req-1' }));

  beforeEach(() => {
    w = new AdminEventsWorld();
    useCase = new RemoveRegistrationUseCase(w.freeSeat, w.regs, w.audit);
    w.event('e1', { capacity: 1, confirmedCount: 1, waitlistCount: 1, nextSeq: 3 });
    w.reg('r1', 'u1', 'CONFIRMED', 1);
    w.reg('w1', 'u2', 'WAITLISTED', 2);
  });

  it('happy: removing a CONFIRMED row promotes #1: ADMIN cancel, ADMIN_REMOVE promotion, audit REGISTRATION_REMOVE', async () => {
    expect(await run('r1')).toEqual({ promotedUserId: 'u2', version: 6 });
    expect(w.regs.rows.get('r1')).toMatchObject({ status: 'CANCELLED', cancelledBy: 'ADMIN', cancelledByUserId: 'a1' });
    expect(w.regs.rows.get('w1')?.status).toBe('CONFIRMED');
    expect(w.regs.promotions).toEqual([expect.objectContaining({ reason: 'ADMIN_REMOVE', registrationId: 'w1', freedByRegistrationId: 'r1' })]);
    expect(w.outbox.messages.map((m) => [m.type, m.data])).toEqual([
      ['RegistrationCancelled', { eventId: 'e1', userId: 'u1', reason: 'ADMIN' }],
      ['RegistrationPromoted', { eventId: 'e1', userId: 'u2' }],
    ]);
    expect(w.auditRepo.rows).toEqual([
      expect.objectContaining({
        action: 'REGISTRATION_REMOVE',
        actorId: 'a1',
        targetType: 'registration',
        targetId: 'r1',
        before: { eventId: 'e1', userId: 'u1', status: 'CONFIRMED' },
        after: { status: 'CANCELLED' },
        requestId: 'req-1',
      }),
    ]);
    expect(w.uow.lockLog).toEqual(['events:e1', 'candidates:e1:51', 'users:a1,u2']);
  });

  it('happy: removing a WAITLISTED row promotes nobody (promotedUserId null)', async () => {
    expect(await run('w1')).toEqual({ promotedUserId: null, version: 6 });
    expect(w.auditRepo.rows[0]).toMatchObject({ before: { eventId: 'e1', userId: 'u2', status: 'WAITLISTED' } });
  });

  it('negative: a row of another event or an unknown id → NOT_FOUND; a CANCELLED row → NOT_SIGNED_UP; no audit row', async () => {
    w.event('e2');
    w.reg('x1', 'u9', 'CONFIRMED', 1, 'e2');
    w.reg('c1', 'u3', 'CANCELLED', 9);
    expect(await codeOf(run('x1'))).toBe('NOT_FOUND');
    expect(await codeOf(run('nope'))).toBe('NOT_FOUND');
    expect(await codeOf(run('c1'))).toBe('NOT_SIGNED_UP');
    expect(await codeOf(run('r1', 'nope'))).toBe('NOT_FOUND');
    expect(w.auditRepo.rows).toEqual([]);
    expect(w.regs.rows.get('x1')?.status).toBe('CONFIRMED');
  });

  it('negative: started → EVENT_STARTED; cancelled → EVENT_CANCELLED', async () => {
    w.event('e1', { startsAt: new Date('2026-12-19T10:00:00Z'), confirmedCount: 1, waitlistCount: 1 });
    expect(await codeOf(run('r1'))).toBe('EVENT_STARTED');
    w.event('e1', { status: 'CANCELLED' });
    expect(await codeOf(run('r1'))).toBe('EVENT_CANCELLED');
    expect(w.regs.rows.get('r1')?.status).toBe('CONFIRMED');
  });

  it('negative: the actor is re-checked with its ADMIN role → UNAUTHENTICATED', async () => {
    w.user('a1', { role: 'USER' });
    expect(await codeOf(run('r1'))).toBe('UNAUTHENTICATED');
    expect(w.regs.rows.get('r1')?.status).toBe('CONFIRMED');
    expect(w.auditRepo.rows).toEqual([]);
  });
});
