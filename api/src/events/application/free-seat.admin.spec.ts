import { FakeCache, FakeIds, FakeOutbox, FakeUnitOfWork, FixedClock } from '../../../test/support/fakes';
import { FakeEvents, FakeRegistrations } from '../../../test/support/fakes/events';
import { NO_HOOKS } from '../../shared/application/hooks';
import { DomainError } from '../../shared/domain/domain-error';
import { Event } from '../domain/event';
import { FreeSeatService } from './free-seat.service';
import { PromoteService } from './promote.service';

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return (e as DomainError).code;
  }
  return 'none';
};

/** T089: "free a seat" by registration id for the admin remove (R§6, R§4 actor re-check with the ADMIN role). */
describe('FreeSeatService by registration id', () => {
  let events: FakeEvents;
  let regs: FakeRegistrations;
  let outbox: FakeOutbox;
  let uow: FakeUnitOfWork;
  let clock: FixedClock;
  let svc: FreeSeatService;
  const admin = { id: 'a1', tokenVersion: 1, role: 'ADMIN' as const };

  const put = (id: string, userId: string, status: 'CONFIRMED' | 'WAITLISTED' | 'CANCELLED', seq: number, eventId = 'e1') =>
    regs.rows.set(id, { id, eventId, userId, status, seq, confirmedAt: status === 'CONFIRMED' ? clock.now() : null, cancelledAt: null });
  const lockRow = (id: string, role: 'USER' | 'ADMIN' = 'USER') => uow.users.set(id, { id, role, status: 'ACTIVE', tokenVersion: 1 });
  const remove = (registrationId: string, actor: typeof admin | null = admin, eventId = 'e1') =>
    uow.write((tx) =>
      svc.freeSeat(tx, { eventId, find: { registrationId }, by: 'ADMIN', byUserId: 'a1', actor, reason: 'ADMIN_REMOVE', requestId: 'req-1' }),
    );

  beforeEach(() => {
    events = new FakeEvents();
    uow = new FakeUnitOfWork();
    regs = new FakeRegistrations(uow.lockLog);
    outbox = new FakeOutbox();
    clock = new FixedClock();
    svc = new FreeSeatService(events, regs, new PromoteService(regs, outbox, new FakeIds()), outbox, new FakeCache(), clock, NO_HOOKS);
    const e = Event.create({ id: 'e1', createdBy: 'org', title: 'Meetup', startsAt: new Date('2026-12-20T10:00:00Z'), capacity: 1 });
    events.rows.set('e1', { ...e.snapshot(), confirmedCount: 1, waitlistCount: 1, nextSeq: 3, version: 5 });
    const other = Event.create({ id: 'e2', createdBy: 'org', title: 'Other', startsAt: new Date('2026-12-20T10:00:00Z'), capacity: 1 });
    events.rows.set('e2', { ...other.snapshot(), confirmedCount: 1, nextSeq: 2 });
    put('r1', 'u1', 'CONFIRMED', 1);
    put('w1', 'u2', 'WAITLISTED', 2);
    put('x1', 'u9', 'CONFIRMED', 1, 'e2');
    ['u1', 'u2', 'u9'].forEach((id) => lockRow(id));
    lockRow('a1', 'ADMIN');
  });

  it('happy: removes the named row by ADMIN, promotes #1, and reports whose spot and what it was', async () => {
    const res = await remove('r1');
    expect(res).toEqual({
      cancelledRegistrationId: 'r1',
      cancelledUserId: 'u1',
      cancelledStatus: 'CONFIRMED',
      promotedRegistrationIds: ['w1'],
      version: 6,
    });
    expect(regs.rows.get('r1')).toMatchObject({ status: 'CANCELLED', cancelledBy: 'ADMIN', cancelledByUserId: 'a1' });
    expect(regs.promotions).toEqual([expect.objectContaining({ registrationId: 'w1', freedByRegistrationId: 'r1', reason: 'ADMIN_REMOVE' })]);
    expect(outbox.messages[0]).toMatchObject({ type: 'RegistrationCancelled', data: { eventId: 'e1', userId: 'u1', reason: 'ADMIN' } });
    expect(uow.lockedUsers).toEqual([{ ids: ['a1', 'u2'], mode: 'share' }]);
  });

  it('happy: a WAITLISTED row only leaves the line', async () => {
    const res = await remove('w1');
    expect(res).toMatchObject({ cancelledUserId: 'u2', cancelledStatus: 'WAITLISTED', promotedRegistrationIds: [] });
    expect(events.rows.get('e1')).toMatchObject({ confirmedCount: 1, waitlistCount: 0 });
  });

  it('negative: a row of another event or an unknown id → NOT_FOUND, checked before the event state and any user lock', async () => {
    expect(await codeOf(remove('x1'))).toBe('NOT_FOUND');
    expect(await codeOf(remove('nope'))).toBe('NOT_FOUND');
    events.rows.set('e1', { ...events.rows.get('e1')!, status: 'CANCELLED' });
    expect(await codeOf(remove('x1'))).toBe('NOT_FOUND');
    expect(uow.lockedUsers).toEqual([]);
  });

  it('negative: a CANCELLED row → NOT_SIGNED_UP; a cancelled event → EVENT_CANCELLED first; a started event → EVENT_STARTED', async () => {
    put('c1', 'u3', 'CANCELLED', 7);
    expect(await codeOf(remove('c1'))).toBe('NOT_SIGNED_UP');
    expect(uow.lockedUsers).toEqual([]);
    events.rows.set('e1', { ...events.rows.get('e1')!, startsAt: new Date('2026-12-19T09:00:00Z') });
    expect(await codeOf(remove('r1'))).toBe('EVENT_STARTED');
    events.rows.set('e1', { ...events.rows.get('e1')!, status: 'CANCELLED' });
    expect(await codeOf(remove('c1'))).toBe('EVENT_CANCELLED');
  });

  it('negative: the actor is re-checked with its role: a USER row or a changed tv → UNAUTHENTICATED, nothing written', async () => {
    lockRow('a1', 'USER');
    expect(await codeOf(remove('r1'))).toBe('UNAUTHENTICATED');
    lockRow('a1', 'ADMIN');
    expect(await codeOf(remove('r1', { ...admin, tokenVersion: 2 }))).toBe('UNAUTHENTICATED');
    expect(regs.rows.get('r1')?.status).toBe('CONFIRMED');
  });

  it('edge: an actor without a role requirement (self cancel) still works for a USER row', async () => {
    const res = await uow.write((tx) =>
      svc.freeSeat(tx, { eventId: 'e1', find: { userId: 'u1' }, by: 'SELF', byUserId: null, actor: { id: 'u1', tokenVersion: 1 }, reason: 'CANCEL', requestId: 'r' }),
    );
    expect(res.cancelledRegistrationId).toBe('r1');
  });
});
