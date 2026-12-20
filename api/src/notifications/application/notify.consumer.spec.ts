import { FakeIds, FakeUnitOfWork } from '../../../test/support/fakes';
import { FakeNotificationFacts, FakeNotifications } from '../../../test/support/fakes/notifications';
import { DeliveredEvent, OutboxType } from '../../shared/application/outbox';
import { NotifyConsumer } from './notify.consumer';

const STARTS = new Date('2027-01-10T19:00:00.000Z');
const OCCURRED = new Date('2026-12-19T10:00:00.000Z');

const delivered = (type: OutboxType, data: Record<string, unknown>, o: { outboxId?: string; id?: string } = {}): DeliveredEvent => ({
  outboxId: o.outboxId ?? '101',
  type,
  aggregateType: 'registration',
  aggregateId: o.id ?? 'reg-1',
  payload: { v: 1, data, meta: { correlationId: 'req-1', aggregateVersion: 3 } },
  occurredAt: OCCURRED,
});

/** T105: outbox event → notification kind, message key and params (FR-020, FR-043, R§7, R§8). */
describe('NotifyConsumer', () => {
  let repo: FakeNotifications;
  let facts: FakeNotificationFacts;
  let uow: FakeUnitOfWork;
  let consumer: NotifyConsumer;

  beforeEach(() => {
    repo = new FakeNotifications();
    facts = new FakeNotificationFacts();
    uow = new FakeUnitOfWork();
    facts.events.set('e1', { title: 'Intro to TypeScript', startsAt: STARTS });
    facts.positions.set('reg-1', 2);
    consumer = new NotifyConsumer(uow, repo, facts, new FakeIds());
  });

  it('happy: named notifications, dead after 8 attempts (R§7)', () => {
    expect(consumer.name).toBe('notifications');
    expect(consumer.deadRule).toBe('attempts');
  });

  it.each([
    ['RegistrationConfirmed', {}, 'CONFIRMED', 'notifications.confirmed', { eventTitle: 'Intro to TypeScript', startsAt: STARTS.toISOString() }],
    [
      'RegistrationWaitlisted',
      {},
      'WAITLISTED',
      'notifications.waitlisted',
      { eventTitle: 'Intro to TypeScript', startsAt: STARTS.toISOString(), position: 2 },
    ],
    ['RegistrationPromoted', {}, 'PROMOTED', 'notifications.promoted', { eventTitle: 'Intro to TypeScript', startsAt: STARTS.toISOString() }],
    [
      'RegistrationCancelled',
      { reason: 'ADMIN' },
      'REMOVED_BY_ADMIN',
      'notifications.removedByAdmin',
      { eventTitle: 'Intro to TypeScript', startsAt: STARTS.toISOString() },
    ],
    [
      'RegistrationCancelled',
      { reason: 'EVENT_CANCELLED' },
      'EVENT_CANCELLED',
      'notifications.eventCancelled',
      { eventTitle: 'Intro to TypeScript', startsAt: STARTS.toISOString() },
    ],
  ] as const)('happy: %s %j → %s with key %s and params', async (type, extra, kind, messageKey, params) => {
    expect(await consumer.handle(delivered(type, { eventId: 'e1', userId: 'u1', ...extra }))).toBe('done');
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0]).toMatchObject({ userId: 'u1', eventId: 'e1', kind, messageKey, params, occurredAt: OCCURRED, readAt: null });
    expect(repo.rows[0].id).toEqual(expect.any(String));
    expect(uow.commits).toBe(1);
  });

  it.each(['SELF', 'USER_DELETED'])('negative: RegistrationCancelled by %s → no notification', async (reason) => {
    expect(await consumer.handle(delivered('RegistrationCancelled', { eventId: 'e1', userId: 'u1', reason }))).toBe('done');
    expect(repo.rows).toEqual([]);
    expect(repo.inbox.size).toBe(0);
  });

  it.each(['EventCreated', 'EventUpdated', 'EventCancelled', 'UserUpdated', 'UserDeleted'] as const)(
    'negative: %s is not a notification event → done, nothing written',
    async (type) => {
      expect(await consumer.handle(delivered(type, { eventId: 'e1', userId: 'u1' }))).toBe('done');
      expect(repo.rows).toEqual([]);
    },
  );

  it('edge: the same outbox event twice → one row (inbox)', async () => {
    const e = delivered('RegistrationPromoted', { eventId: 'e1', userId: 'u1' });
    await consumer.handle(e);
    await consumer.handle(e);
    expect(repo.rows).toHaveLength(1);
  });

  it('edge: two different outbox events for one user → two rows', async () => {
    await consumer.handle(delivered('RegistrationPromoted', { eventId: 'e1', userId: 'u1' }, { outboxId: '1' }));
    await consumer.handle(delivered('RegistrationPromoted', { eventId: 'e1', userId: 'u1' }, { outboxId: '2' }));
    expect(repo.rows).toHaveLength(2);
  });

  it('negative: the event row is missing → throws (the delivery retries), nothing written', async () => {
    await expect(consumer.handle(delivered('RegistrationConfirmed', { eventId: 'gone', userId: 'u1' }))).rejects.toThrow(/event/i);
    expect(repo.rows).toEqual([]);
  });

  it('negative: a waitlisted registration without a position → throws, nothing written', async () => {
    await expect(consumer.handle(delivered('RegistrationWaitlisted', { eventId: 'e1', userId: 'u1' }, { id: 'no-such-reg' }))).rejects.toThrow(/position/i);
    expect(repo.rows).toEqual([]);
  });

  it.each([
    ['userId', { eventId: 'e1' }],
    ['eventId', { userId: 'u1' }],
    ['userId', { eventId: 'e1', userId: 7 }],
  ])('validation: payload without a usable %s → throws, nothing written', async (field, data) => {
    await expect(consumer.handle(delivered('RegistrationConfirmed', data))).rejects.toThrow(field);
    expect(repo.rows).toEqual([]);
  });

  it('negative: the insert fails → the error reaches the relay (a retry follows)', async () => {
    repo.failInsert = new Error('db down');
    await expect(consumer.handle(delivered('RegistrationConfirmed', { eventId: 'e1', userId: 'u1' }))).rejects.toThrow('db down');
    expect(uow.rollbacks).toBe(1);
  });
});
