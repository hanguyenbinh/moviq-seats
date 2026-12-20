import { FakeCache, FakeIds, FakeOutbox, FakeUnitOfWork, FixedClock } from '../../../test/support/fakes';
import { FakeEvents, FakeRegistrations } from '../../../test/support/fakes/events';
import { FreeSeatService } from '../../events/application/free-seat.service';
import { PromoteService } from '../../events/application/promote.service';
import { Event } from '../../events/domain/event';
import { Registration } from '../../events/domain/registration';
import { NO_HOOKS } from '../../shared/application/hooks';
import { DeliveredEvent } from '../../shared/application/outbox';
import { DomainError } from '../../shared/domain/domain-error';
import { UserDeletionConsumer } from './user-deletion.consumer';

const deleted = (userId: string): DeliveredEvent => ({
  outboxId: '1',
  type: 'UserDeleted',
  aggregateType: 'user',
  aggregateId: userId,
  payload: { v: 1, data: {}, meta: { correlationId: 'req-1', aggregateVersion: 4 } },
  occurredAt: new Date('2026-12-19T10:00:00Z'),
});

/** T098: the `user-deletion` consumer frees a deleted user's spots on not-started events (R§7, FR-017). */
describe('UserDeletionConsumer', () => {
  let events: FakeEvents;
  let regs: FakeRegistrations;
  let outbox: FakeOutbox;
  let uow: FakeUnitOfWork;
  let clock: FixedClock;
  let consumer: UserDeletionConsumer;

  const event = (id: string, o: { startsAt?: Date; confirmed?: number; waitlist?: number; capacity?: number } = {}) => {
    const e = Event.create({ id, createdBy: 'org', title: id, startsAt: o.startsAt ?? new Date('2026-12-20T10:00:00Z'), capacity: o.capacity ?? 1 });
    events.rows.set(id, { ...e.snapshot(), confirmedCount: o.confirmed ?? 1, waitlistCount: o.waitlist ?? 0, nextSeq: 10, version: 5 });
  };
  const reg = (id: string, eventId: string, userId: string, status: 'CONFIRMED' | 'WAITLISTED' | 'CANCELLED', seq = 1) =>
    regs.rows.set(id, { id, eventId, userId, status, seq, confirmedAt: status === 'CONFIRMED' ? clock.now() : null, cancelledAt: null });

  beforeEach(() => {
    events = new FakeEvents();
    uow = new FakeUnitOfWork();
    regs = new FakeRegistrations(uow.lockLog, events);
    outbox = new FakeOutbox();
    clock = new FixedClock();
    const promote = new PromoteService(regs, outbox, new FakeIds());
    const freeSeat = new FreeSeatService(events, regs, promote, outbox, new FakeCache(), clock, NO_HOOKS);
    consumer = new UserDeletionConsumer(uow, regs, freeSeat, clock);
  });

  it('is a long-lived consumer named user-deletion (dead after 24 h, R§7)', () => {
    expect([consumer.name, consumer.deadRule]).toEqual(['user-deletion', 'duration']);
  });

  it('happy: frees the CONFIRMED spot (reason USER_DELETED), promotes #1 of the waitlist, answers done; one tx per row', async () => {
    event('e1', { waitlist: 1 });
    reg('r1', 'e1', 'u1', 'CONFIRMED', 1);
    reg('w1', 'e1', 'u2', 'WAITLISTED', 2);
    uow.users.set('u2', { id: 'u2', role: 'USER', status: 'ACTIVE', tokenVersion: 1 });
    expect(await consumer.handle(deleted('u1'))).toBe('done');
    expect(regs.rows.get('r1')).toMatchObject({ status: 'CANCELLED', cancelledBy: 'USER_DELETED', cancelledAt: clock.now() });
    expect(regs.rows.get('w1')?.status).toBe('CONFIRMED');
    expect(regs.promotions).toEqual([{ id: expect.any(String), eventId: 'e1', registrationId: 'w1', freedByRegistrationId: 'r1', reason: 'USER_DELETED' }]);
    expect(outbox.messages.map((m) => [m.type, m.data, m.correlationId])).toEqual([
      ['RegistrationCancelled', { eventId: 'e1', userId: 'u1', reason: 'USER_DELETED' }, 'req-1'],
      ['RegistrationPromoted', { eventId: 'e1', userId: 'u2' }, 'req-1'],
    ]);
    expect(uow.commits).toBe(1);
    expect(uow.lockedUsers).toEqual([{ ids: ['u2'], mode: 'share' }]);
  });

  it('happy: a WAITLISTED spot only leaves the line; no user lock without candidates', async () => {
    event('e1', { confirmed: 1, waitlist: 1 });
    reg('w1', 'e1', 'u1', 'WAITLISTED', 2);
    expect(await consumer.handle(deleted('u1'))).toBe('done');
    expect(regs.rows.get('w1')).toMatchObject({ status: 'CANCELLED', cancelledBy: 'USER_DELETED' });
    expect(events.rows.get('e1')).toMatchObject({ confirmedCount: 1, waitlistCount: 0 });
    expect(uow.lockedUsers).toEqual([]);
  });

  it('edge: spots on started events and rows already CANCELLED are left alone (FR-017)', async () => {
    event('started', { startsAt: new Date('2026-12-19T09:00:00Z') });
    event('e3');
    reg('r1', 'started', 'u1', 'CONFIRMED');
    reg('r3', 'e3', 'u1', 'CANCELLED');
    expect(await consumer.handle(deleted('u1'))).toBe('done');
    expect(regs.rows.get('r1')?.status).toBe('CONFIRMED');
    expect(regs.rows.get('r3')?.status).toBe('CANCELLED');
    expect(uow.commits).toBe(0);
    expect(outbox.messages).toEqual([]);
  });

  it('edge: at most 50 rows per dispatch, then "continue"; the next dispatch finishes', async () => {
    for (let i = 0; i < 51; i++) {
      event(`e${i}`);
      reg(`r${String(i).padStart(2, '0')}`, `e${i}`, 'u1', 'CONFIRMED');
    }
    expect(await consumer.handle(deleted('u1'))).toBe('continue');
    expect(uow.commits).toBe(50);
    expect(await consumer.handle(deleted('u1'))).toBe('done');
    expect(uow.commits).toBe(51);
    expect([...regs.rows.values()].every((r) => r.status === 'CANCELLED')).toBe(true);
  });

  it('edge: a row whose event started or whose spot vanished since the page was read is skipped', async () => {
    event('started', { startsAt: new Date('2026-12-19T09:00:00Z') });
    event('e2');
    reg('r1', 'started', 'u1', 'CONFIRMED');
    reg('r2', 'e2', 'u1', 'CANCELLED');
    regs.listOpenOfUser = async () => [Registration.restore(regs.rows.get('r1')!), Registration.restore({ ...regs.rows.get('r2')!, status: 'CONFIRMED' })];
    expect(await consumer.handle(deleted('u1'))).toBe('done');
    expect(regs.rows.get('r1')?.status).toBe('CONFIRMED');
  });

  it('negative: any other error stops the dispatch and propagates (the relay retries)', async () => {
    event('e1');
    reg('r1', 'e1', 'u1', 'CONFIRMED');
    regs.save = async () => {
      throw new DomainError('BUSY_RETRY');
    };
    await expect(consumer.handle(deleted('u1'))).rejects.toMatchObject({ code: 'BUSY_RETRY' });
  });

  it('edge: other event types are acknowledged without work', async () => {
    event('e1');
    reg('r1', 'e1', 'u1', 'CONFIRMED');
    expect(await consumer.handle({ ...deleted('u1'), type: 'UserUpdated' })).toBe('done');
    expect(regs.rows.get('r1')?.status).toBe('CONFIRMED');
  });
});
