import { FakeCache, FakeIds, FakeOutbox, FakeUnitOfWork, FixedClock } from '../../../test/support/fakes';
import { FakeEvents } from '../../../test/support/fakes/events';
import { DomainError } from '../../shared/domain/domain-error';
import { CreateEventUseCase } from './create-event.use-case';

/** T053: create event (FR-005, R§7, R§9). */
describe('CreateEventUseCase', () => {
  let events: FakeEvents;
  let outbox: FakeOutbox;
  let cache: FakeCache;
  let uow: FakeUnitOfWork;
  let useCase: CreateEventUseCase;
  const input = { title: 'Meetup', startsAt: '2026-12-25T19:00:00+07:00', capacity: 50 };

  beforeEach(() => {
    events = new FakeEvents();
    outbox = new FakeOutbox();
    cache = new FakeCache();
    uow = new FakeUnitOfWork();
    useCase = new CreateEventUseCase(events, outbox, cache, new FakeIds(), new FixedClock());
  });

  it('happy: stores the event of the caller; outbox EventCreated with aggregateVersion 1 in the same tx', async () => {
    const draft = useCase.prepare(input);
    const ev = await uow.write((tx) => useCase.execute(tx, { draft, userId: 'u1', requestId: 'req-1' }));
    const s = ev.snapshot();
    expect(events.rows.get(s.id)).toMatchObject({ title: 'Meetup', capacity: 50, createdBy: 'u1', version: 1, status: 'SCHEDULED' });
    expect(outbox.messages).toEqual([
      { type: 'EventCreated', aggregateType: 'event', aggregateId: s.id, data: {}, aggregateVersion: 1, correlationId: 'req-1' },
    ]);
  });

  it('happy: events:gen INCR runs after commit, not inside the tx', async () => {
    const draft = useCase.prepare(input);
    await uow.write(async (tx) => {
      await useCase.execute(tx, { draft, userId: 'u1', requestId: 'r' });
      expect(await cache.get('events:gen')).toBe(0);
    });
    expect(await cache.get('events:gen')).toBe(1);
  });

  it('negative: a rolled-back tx → no events:gen INCR', async () => {
    const draft = useCase.prepare(input);
    await expect(
      uow.write(async (tx) => {
        await useCase.execute(tx, { draft, userId: 'u1', requestId: 'r' });
        throw new Error('later step failed');
      }),
    ).rejects.toThrow('later step failed');
    expect(await cache.get('events:gen')).toBe(0);
  });

  it('validation: prepare uses the clock — a start before "now" → START_IN_PAST', () => {
    expect(() => useCase.prepare({ ...input, startsAt: '2026-12-19T09:00:00Z' })).toThrow(new DomainError('START_IN_PAST'));
  });
});
