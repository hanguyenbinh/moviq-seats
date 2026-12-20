import { FakeCache } from '../../../../test/support/fakes';
import { DeliveredEvent } from '../../application/outbox';
import { CacheInvalidatorConsumer } from './cache-invalidator.consumer';

const delivered = (type: string, o: { id?: string; v?: number; data?: Record<string, unknown> } = {}): DeliveredEvent =>
  ({
    outboxId: '1',
    type,
    aggregateType: 'x',
    aggregateId: o.id ?? 'agg-1',
    payload: { v: 1, data: o.data ?? {}, meta: { correlationId: 'r', aggregateVersion: o.v ?? 5 } },
    occurredAt: new Date(),
  }) as DeliveredEvent;

/** Coverage review 2026-12-19: outbox repair of the cache (R§7, R§9; T035). */
describe('CacheInvalidatorConsumer', () => {
  let cache: FakeCache;
  let consumer: CacheInvalidatorConsumer;

  beforeEach(() => {
    cache = new FakeCache();
    consumer = new CacheInvalidatorConsumer(cache);
  });

  it('happy: long-lived consumer named cache-invalidator', () => {
    expect(consumer.name).toBe('cache-invalidator');
    expect(consumer.deadRule).toBe('duration');
  });

  it.each(['EventCreated', 'EventUpdated', 'EventCancelled'])('happy: %s → raise event:{id} to the version and INCR events:gen', async (type) => {
    expect(await consumer.handle(delivered(type, { id: 'e1', v: 4 }))).toBe('done');
    expect(cache.store.get('event:e1')?.floor).toBe(4);
    expect(await cache.get('events:gen')).toBe(1);
    expect(await cache.get('names:gen')).toBe(0);
  });

  it.each(['RegistrationConfirmed', 'RegistrationWaitlisted', 'RegistrationPromoted', 'RegistrationCancelled'])(
    'happy: %s → raise the event of data.eventId; no generation change',
    async (type) => {
      await consumer.handle(delivered(type, { id: 'reg-1', v: 9, data: { eventId: 'e7' } }));
      expect(cache.store.get('event:e7')?.floor).toBe(9);
      expect(cache.store.has('event:reg-1')).toBe(false);
      expect(await cache.get('events:gen')).toBe(0);
    },
  );

  it('edge: a registration message without eventId falls back to the aggregate id', async () => {
    await consumer.handle(delivered('RegistrationConfirmed', { id: 'e2', v: 3, data: { eventId: 42 } }));
    expect(cache.store.get('event:e2')?.floor).toBe(3);
  });

  it.each(['UserUpdated', 'UserDeleted'])('happy: %s → raise user:{id}:auth and INCR names:gen', async (type) => {
    await consumer.handle(delivered(type, { id: 'u1', v: 6 }));
    expect(cache.store.get('user:u1:auth')?.floor).toBe(6);
    expect(await cache.get('names:gen')).toBe(1);
  });

  it('negative: an unknown type changes nothing and is acked', async () => {
    expect(await consumer.handle(delivered('ProbeHappened'))).toBe('done');
    expect(cache.store.size).toBe(0);
    expect(cache.counters.size).toBe(0);
  });

  it.each([
    ['EventCreated', { id: 'e1', v: 4 }],
    ['EventUpdated', { id: 'e1', v: 4 }],
    ['EventCancelled', { id: 'e1', v: 4 }],
    ['RegistrationConfirmed', { id: 'r1', v: 4, data: { eventId: 'e1' } }],
    ['RegistrationWaitlisted', { id: 'r1', v: 4, data: { eventId: 'e1' } }],
    ['RegistrationPromoted', { id: 'r1', v: 4, data: { eventId: 'e1' } }],
    ['RegistrationCancelled', { id: 'r1', v: 4, data: { eventId: 'e1' } }],
    ['UserUpdated', { id: 'u1', v: 4 }],
    ['UserDeleted', { id: 'u1', v: 4 }],
  ])('negative: %s with Redis unreachable fails the delivery (retry), it is not acked unrepaired (R§7, R§9; review D3)', async (type, o) => {
    cache.redisDown = true;
    await expect(consumer.handle(delivered(type, o))).rejects.toThrow('cache floor not raised');
    expect(cache.counters.size).toBe(0);
  });

  it('edge: the delivery retried after Redis is back raises the floor and is acked', async () => {
    cache.redisDown = true;
    await expect(consumer.handle(delivered('EventUpdated', { id: 'e1', v: 4 }))).rejects.toThrow('cache floor not raised');
    cache.redisDown = false;
    expect(await consumer.handle(delivered('EventUpdated', { id: 'e1', v: 4 }))).toBe('done');
    expect(cache.store.get('event:e1')?.floor).toBe(4);
    expect(await cache.get('events:gen')).toBe(1);
  });

  it('edge: floors only rise — an older version after a newer one keeps the higher floor', async () => {
    await consumer.handle(delivered('EventUpdated', { id: 'e1', v: 8 }));
    await consumer.handle(delivered('EventUpdated', { id: 'e1', v: 3 }));
    expect(cache.store.get('event:e1')?.floor).toBe(8);
  });
});
