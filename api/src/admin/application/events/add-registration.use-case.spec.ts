import { AdminEventsWorld } from '../../../../test/support/fakes/admin';
import { DomainError } from '../../../shared/domain/domain-error';
import { AddRegistrationUseCase } from './add-registration.use-case';

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return (e as DomainError).code;
  }
  return 'none';
};

/** T089: POST /admin/events/:id/registrations (R§6 admin add attendee, R§4 target re-check, CT-27). */
describe('AddRegistrationUseCase', () => {
  let w: AdminEventsWorld;
  let useCase: AddRegistrationUseCase;
  const run = (userId = 'u1', eventId = 'e1') => w.uow.write((tx) => useCase.execute(tx, { eventId, userId, actor: w.actor, requestId: 'req-1' }));

  beforeEach(() => {
    w = new AdminEventsWorld();
    useCase = new AddRegistrationUseCase(w.uow, w.events, w.regs, w.users, w.outbox, w.audit, w.cache, w.ids, w.clock, w.hooks);
    w.event('e1', { capacity: 2, confirmedCount: 1, nextSeq: 2 });
    w.user('u1');
  });

  it('happy: a free seat → CONFIRMED; RegistrationConfirmed; audit REGISTRATION_ADD; floor after commit', async () => {
    const res = await run();
    expect(res).toEqual({ registrationId: expect.any(String), status: 'CONFIRMED', version: 6 });
    expect(w.regs.rows.get(res.registrationId)).toMatchObject({ eventId: 'e1', userId: 'u1', status: 'CONFIRMED', seq: 2 });
    expect(w.events.rows.get('e1')).toMatchObject({ confirmedCount: 2, nextSeq: 3, version: 6 });
    expect(w.outbox.messages).toEqual([
      {
        type: 'RegistrationConfirmed',
        aggregateType: 'registration',
        aggregateId: res.registrationId,
        data: { eventId: 'e1', userId: 'u1' },
        aggregateVersion: 6,
        correlationId: 'req-1',
      },
    ]);
    expect(w.auditRepo.rows).toEqual([
      expect.objectContaining({
        action: 'REGISTRATION_ADD',
        targetType: 'registration',
        targetId: res.registrationId,
        before: null,
        after: { eventId: 'e1', userId: 'u1', status: 'CONFIRMED' },
      }),
    ]);
    expect(w.cache.store.get('event:e1')?.floor).toBe(6);
  });

  it('happy: a full event → WAITLISTED, RegistrationWaitlisted', async () => {
    w.event('e1', { capacity: 1, confirmedCount: 1, nextSeq: 2 });
    const res = await run();
    expect(res.status).toBe('WAITLISTED');
    expect(w.outbox.types()).toEqual(['RegistrationWaitlisted']);
    expect(w.events.rows.get('e1')).toMatchObject({ waitlistCount: 1, confirmedCount: 1 });
  });

  it('happy: the target is in the user lock batch with the actor (FOR SHARE) after the target read and the event lock (R§4, R§19 afterTargetRead)', async () => {
    w.hooks.onPoint.set('afterTargetRead', () => w.uow.lockLog.push('hook:afterTargetRead'));
    await run();
    expect(w.uow.lockLog).toEqual(['hook:afterTargetRead', 'events:e1', 'users:a1,u1']);
    expect(w.uow.lockedUsers).toEqual([{ ids: ['a1', 'u1'], mode: 'share' }]);
  });

  it('happy: a user who cancelled before can be added again (new row, new seq, FR-013)', async () => {
    w.reg('old', 'u1', 'CANCELLED', 1);
    const res = await run();
    expect(res.registrationId).not.toBe('old');
    expect(w.regs.rows.get(res.registrationId)).toMatchObject({ status: 'CONFIRMED', seq: 2 });
  });

  it('negative: unknown event or unknown user → NOT_FOUND before any lock', async () => {
    expect(await codeOf(run('u1', 'nope'))).toBe('NOT_FOUND');
    expect(await codeOf(run('ghost'))).toBe('NOT_FOUND');
    expect(w.uow.lockLog).toEqual([]);
  });

  it('negative: DISABLED or DELETED target → USER_NOT_ACTIVE; no row, outbox or audit', async () => {
    w.user('u2', { status: 'DISABLED' });
    w.user('u3', { status: 'DELETED' });
    expect(await codeOf(run('u2'))).toBe('USER_NOT_ACTIVE');
    expect(await codeOf(run('u3'))).toBe('USER_NOT_ACTIVE');
    expect([w.regs.rows.size, w.outbox.messages.length, w.auditRepo.rows.length]).toEqual([0, 0, 0]);
  });

  it('CT-27: the target deleted between the read and the lock → USER_NOT_ACTIVE, no CONFIRMED row for a DELETED user', async () => {
    w.hooks.onPoint.set('afterTargetRead', () => w.user('u1', { status: 'DELETED' }));
    expect(await codeOf(run())).toBe('USER_NOT_ACTIVE');
    expect(w.regs.rows.size).toBe(0);
    expect(w.events.rows.get('e1')).toMatchObject({ confirmedCount: 1, version: 5 });
  });

  it('negative: an active spot (CONFIRMED or WAITLISTED) → ALREADY_SIGNED_UP (the admin path maps it to 409); nothing written', async () => {
    w.reg('r1', 'u1', 'CONFIRMED', 1);
    expect(await codeOf(run())).toBe('ALREADY_SIGNED_UP');
    w.regs.rows.set('r1', { ...w.regs.rows.get('r1')!, status: 'WAITLISTED' });
    expect(await codeOf(run())).toBe('ALREADY_SIGNED_UP');
    expect([w.outbox.messages.length, w.auditRepo.rows.length]).toEqual([0, 0]);
  });

  it('negative: check order cancelled → EVENT_CANCELLED, started → EVENT_STARTED, both before the target state and any user lock', async () => {
    w.user('u2', { status: 'DISABLED' });
    w.event('e1', { status: 'CANCELLED', capacity: 2, confirmedCount: 0, nextSeq: 1 });
    expect(await codeOf(run('u2'))).toBe('EVENT_CANCELLED');
    w.event('e1', { startsAt: new Date('2026-12-19T10:00:00Z') });
    expect(await codeOf(run('u2'))).toBe('EVENT_STARTED');
    expect(w.uow.lockedUsers).toEqual([]);
  });

  it('negative: the actor is re-checked under the lock → UNAUTHENTICATED', async () => {
    w.user('a1', { role: 'USER' });
    expect(await codeOf(run())).toBe('UNAUTHENTICATED');
    expect(w.regs.rows.size).toBe(0);
  });
});
