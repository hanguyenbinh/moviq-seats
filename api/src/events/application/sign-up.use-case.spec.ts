import { FakeCache, FakeIds, FakeOutbox, FakeUnitOfWork, FixedClock } from '../../../test/support/fakes';
import { FakeEvents, FakeRegistrations } from '../../../test/support/fakes/events';
import { DomainError } from '../../shared/domain/domain-error';
import { Event } from '../domain/event';
import { SignUpUseCase } from './sign-up.use-case';

/** T068: sign-up use case (R§4 lock order and actor re-check, R§6, R§7, R§9). */
describe('SignUpUseCase', () => {
  let events: FakeEvents;
  let regs: FakeRegistrations;
  let outbox: FakeOutbox;
  let cache: FakeCache;
  let uow: FakeUnitOfWork;
  let clock: FixedClock;
  let useCase: SignUpUseCase;
  const user = { id: 'u1', tokenVersion: 2 };

  const seed = (o: { capacity?: number; startsAt?: Date; status?: 'SCHEDULED' | 'CANCELLED' } = {}) => {
    const e = Event.create({ id: 'e1', createdBy: 'org', title: 'Meetup', startsAt: o.startsAt ?? new Date('2026-12-20T10:00:00Z'), capacity: o.capacity ?? 1 });
    events.rows.set('e1', { ...e.snapshot(), status: o.status ?? 'SCHEDULED' });
  };
  const run = (u = user) => uow.write((tx) => useCase.execute(tx, { eventId: 'e1', user: u, requestId: 'req-1' }));

  beforeEach(() => {
    events = new FakeEvents();
    regs = new FakeRegistrations();
    outbox = new FakeOutbox();
    cache = new FakeCache();
    uow = new FakeUnitOfWork();
    clock = new FixedClock();
    uow.users.set('u1', { id: 'u1', role: 'USER', status: 'ACTIVE', tokenVersion: 2 });
    uow.users.set('u2', { id: 'u2', role: 'USER', status: 'ACTIVE', tokenVersion: 1 });
    useCase = new SignUpUseCase(events, regs, outbox, cache, new FakeIds(), clock);
    seed();
  });

  it('happy: event locked before the caller (FOR SHARE); CONFIRMED row; version + 1; RegistrationConfirmed with the new version', async () => {
    const res = await run();
    expect(uow.lockLog).toEqual(['events:e1', 'users:u1']);
    expect(uow.lockedUsers).toEqual([{ ids: ['u1'], mode: 'share' }]);
    expect(res).toEqual({ alreadySignedUp: false, registrationId: res.registrationId, status: 'CONFIRMED', version: 2 });
    expect(regs.rows.get(res.registrationId)).toMatchObject({ eventId: 'e1', userId: 'u1', status: 'CONFIRMED', seq: 1 });
    expect(events.rows.get('e1')).toMatchObject({ confirmedCount: 1, waitlistCount: 0, nextSeq: 2, version: 2 });
    expect(outbox.messages).toEqual([
      {
        type: 'RegistrationConfirmed',
        aggregateType: 'registration',
        aggregateId: res.registrationId,
        data: { eventId: 'e1', userId: 'u1' },
        aggregateVersion: 2,
        correlationId: 'req-1',
      },
    ]);
  });

  it('happy: full event → WAITLISTED and RegistrationWaitlisted', async () => {
    await run();
    const res = await run({ id: 'u2', tokenVersion: 1 });
    expect(res).toMatchObject({ status: 'WAITLISTED', version: 3, alreadySignedUp: false });
    expect(outbox.messages.map((m) => m.type)).toEqual(['RegistrationConfirmed', 'RegistrationWaitlisted']);
    expect(events.rows.get('e1')).toMatchObject({ confirmedCount: 1, waitlistCount: 1, nextSeq: 3 });
  });

  it('happy: the event floor is raised to the new version after commit, not inside the tx (R§9)', async () => {
    await uow.write(async (tx) => {
      await useCase.execute(tx, { eventId: 'e1', user, requestId: 'r' });
      expect(cache.store.get('event:e1')).toBeUndefined();
    });
    expect(cache.store.get('event:e1')?.floor).toBe(2);
  });

  it('edge: an active spot → alreadySignedUp with the current version; no row, no outbox, no floor raise', async () => {
    const first = await run();
    outbox.messages.length = 0;
    cache.store.clear();
    const again = await run();
    expect(again).toEqual({ alreadySignedUp: true, registrationId: first.registrationId, status: 'CONFIRMED', version: 2 });
    expect(regs.rows.size).toBe(1);
    expect(outbox.messages).toEqual([]);
    expect(cache.store.size).toBe(0);
  });

  it('negative: unknown event → NOT_FOUND before any user lock', async () => {
    events.rows.clear();
    await expect(run()).rejects.toThrow(new DomainError('NOT_FOUND'));
    expect(uow.lockedUsers).toEqual([]);
  });

  it('negative: cancelled → EVENT_CANCELLED, started → EVENT_STARTED; both before the user lock, nothing written', async () => {
    seed({ status: 'CANCELLED' });
    await expect(run()).rejects.toThrow(new DomainError('EVENT_CANCELLED'));
    seed({ startsAt: clock.now() });
    await expect(run()).rejects.toThrow(new DomainError('EVENT_STARTED'));
    expect(uow.lockedUsers).toEqual([]);
    expect(regs.rows.size).toBe(0);
    expect(outbox.messages).toEqual([]);
  });

  it.each([
    ['disabled', { status: 'DISABLED' as const, tokenVersion: 2 }],
    ['deleted', { status: 'DELETED' as const, tokenVersion: 2 }],
    ['revoked token', { status: 'ACTIVE' as const, tokenVersion: 3 }],
  ])('negative: actor re-check under the lock fails (%s) → UNAUTHENTICATED, nothing written (R§4)', async (_n, o) => {
    uow.users.set('u1', { id: 'u1', role: 'USER', ...o });
    await expect(run()).rejects.toThrow(new DomainError('UNAUTHENTICATED'));
    expect(regs.rows.size).toBe(0);
    expect(events.rows.get('e1')?.version).toBe(1);
  });

  it('negative: the caller row is gone → UNAUTHENTICATED', async () => {
    uow.users.delete('u1');
    await expect(run()).rejects.toThrow(new DomainError('UNAUTHENTICATED'));
  });
});
