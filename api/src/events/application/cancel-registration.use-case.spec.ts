import { FakeCache, FakeIds, FakeOutbox, FakeUnitOfWork, FixedClock } from '../../../test/support/fakes';
import { FakeEvents, FakeRegistrations } from '../../../test/support/fakes/events';
import { NO_HOOKS } from '../../shared/application/hooks';
import { DomainError } from '../../shared/domain/domain-error';
import { Event } from '../domain/event';
import { CancelRegistrationUseCase } from './cancel-registration.use-case';
import { FreeSeatService } from './free-seat.service';
import { PromoteService } from './promote.service';

/** T076: self cancel through "free a seat" (R§4 lock order, R§6, R§7, R§9; FR-011, FR-012). */
describe('CancelRegistrationUseCase', () => {
  let events: FakeEvents;
  let regs: FakeRegistrations;
  let outbox: FakeOutbox;
  let cache: FakeCache;
  let uow: FakeUnitOfWork;
  let clock: FixedClock;
  let useCase: CancelRegistrationUseCase;
  const user = { id: 'u1', tokenVersion: 1 };

  const put = (id: string, userId: string, status: 'CONFIRMED' | 'WAITLISTED' | 'CANCELLED', seq: number) =>
    regs.rows.set(id, { id, eventId: 'e1', userId, status, seq, confirmedAt: status === 'CONFIRMED' ? clock.now() : null, cancelledAt: null });
  const active = (id: string) => uow.users.set(id, { id, role: 'USER', status: 'ACTIVE', tokenVersion: 1 });
  const run = (u = user) => uow.write((tx) => useCase.execute(tx, { eventId: 'e1', user: u, requestId: 'req-1' }));

  beforeEach(() => {
    events = new FakeEvents();
    uow = new FakeUnitOfWork();
    regs = new FakeRegistrations(uow.lockLog);
    outbox = new FakeOutbox();
    cache = new FakeCache();
    clock = new FixedClock();
    const ids = new FakeIds();
    const promote = new PromoteService(regs, outbox, ids);
    useCase = new CancelRegistrationUseCase(new FreeSeatService(events, regs, promote, outbox, cache, clock, NO_HOOKS));
    const e = Event.create({ id: 'e1', createdBy: 'org', title: 'Meetup', startsAt: new Date('2026-12-20T10:00:00Z'), capacity: 1 });
    events.rows.set('e1', { ...e.snapshot(), confirmedCount: 1, waitlistCount: 2, nextSeq: 4, version: 5 });
    put('r1', 'u1', 'CONFIRMED', 1);
    put('w2', 'u3', 'WAITLISTED', 3);
    put('w1', 'u2', 'WAITLISTED', 2);
    ['u1', 'u2', 'u3'].forEach(active);
  });

  it('happy: event lock → candidates → one user batch (caller + candidates, FOR SHARE, id order); #1 promoted with a promotion row', async () => {
    const res = await run();
    expect(uow.lockLog).toEqual(['events:e1', 'candidates:e1:51', 'users:u1,u2,u3']);
    expect(uow.lockedUsers).toEqual([{ ids: ['u1', 'u2', 'u3'], mode: 'share' }]);
    expect(res).toEqual({ promotedRegistrationId: 'w1', version: 6 });
    expect(regs.rows.get('r1')).toMatchObject({ status: 'CANCELLED', cancelledBy: 'SELF', cancelledAt: clock.now() });
    expect(regs.rows.get('w1')).toMatchObject({ status: 'CONFIRMED', confirmedAt: clock.now() });
    expect(regs.rows.get('w2')?.status).toBe('WAITLISTED');
    expect(regs.promotions).toEqual([
      { id: expect.any(String), eventId: 'e1', registrationId: 'w1', freedByRegistrationId: 'r1', reason: 'CANCEL' },
    ]);
    expect(events.rows.get('e1')).toMatchObject({ confirmedCount: 1, waitlistCount: 1, version: 6 });
    expect(outbox.messages.map((m) => [m.type, m.aggregateId, m.data, m.aggregateVersion])).toEqual([
      ['RegistrationCancelled', 'r1', { eventId: 'e1', userId: 'u1', reason: 'SELF' }, 6],
      ['RegistrationPromoted', 'w1', { eventId: 'e1', userId: 'u2' }, 6],
    ]);
  });

  it('happy: the event floor is raised after commit only (R§9)', async () => {
    await uow.write(async (tx) => {
      await useCase.execute(tx, { eventId: 'e1', user, requestId: 'r' });
      expect(cache.store.get('event:e1')).toBeUndefined();
    });
    expect(cache.store.get('event:e1')?.floor).toBe(6);
  });

  it('happy: cancelling a waitlisted spot reads no candidates and locks only the caller', async () => {
    const res = await run({ id: 'u2', tokenVersion: 1 });
    expect(res).toEqual({ promotedRegistrationId: null, version: 6 });
    expect(uow.lockLog).toEqual(['events:e1', 'users:u2']);
    expect(events.rows.get('e1')).toMatchObject({ confirmedCount: 1, waitlistCount: 1 });
    expect(outbox.types()).toEqual(['RegistrationCancelled']);
  });

  it('edge: a deleted waitlister at the head is cancelled (USER_DELETED, own outbox event) and the next promoted', async () => {
    uow.users.set('u2', { id: 'u2', role: 'USER', status: 'DELETED', tokenVersion: 2 });
    const res = await run();
    expect(res.promotedRegistrationId).toBe('w2');
    expect(regs.rows.get('w1')).toMatchObject({ status: 'CANCELLED', cancelledBy: 'USER_DELETED' });
    expect(outbox.messages.map((m) => [m.type, m.data.reason ?? null])).toEqual([
      ['RegistrationCancelled', 'SELF'],
      ['RegistrationCancelled', 'USER_DELETED'],
      ['RegistrationPromoted', null],
    ]);
  });

  it('negative: no active spot → NOT_SIGNED_UP; nothing written', async () => {
    regs.rows.delete('r1');
    await expect(run()).rejects.toThrow(new DomainError('NOT_SIGNED_UP'));
    expect(outbox.messages).toEqual([]);
  });

  it('negative: unknown event → NOT_FOUND; started → EVENT_STARTED; both before any user lock', async () => {
    clock.current = new Date('2026-12-20T10:00:00Z');
    await expect(run()).rejects.toThrow(new DomainError('EVENT_STARTED'));
    events.rows.clear();
    await expect(run()).rejects.toThrow(new DomainError('NOT_FOUND'));
    expect(uow.lockedUsers).toEqual([]);
  });

  it('negative: the caller fails the re-check under the lock → UNAUTHENTICATED, nothing written', async () => {
    uow.users.set('u1', { id: 'u1', role: 'USER', status: 'ACTIVE', tokenVersion: 9 });
    await expect(run()).rejects.toThrow(new DomainError('UNAUTHENTICATED'));
    expect(regs.rows.get('r1')?.status).toBe('CONFIRMED');
    expect(regs.promotions).toEqual([]);
  });

  it('edge: a candidate whose user row is missing from the lock result is handled as DELETED', async () => {
    uow.users.delete('u2');
    const res = await run();
    expect(res.promotedRegistrationId).toBe('w2');
    expect(regs.rows.get('w1')).toMatchObject({ status: 'CANCELLED', cancelledBy: 'USER_DELETED' });
  });
});
