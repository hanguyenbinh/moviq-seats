import { FakeCache, FakeIds, FakeOutbox, FakeUnitOfWork, FixedClock } from '../../../test/support/fakes';
import { FakeEvents } from '../../../test/support/fakes/events';
import { DomainError } from '../../shared/domain/domain-error';
import { CreateEventUseCase } from './create-event.use-case';

/** T124: the caller of POST /events is re-checked in the user lock batch (R§4). */
describe('CreateEventUseCase actor re-check', () => {
  const input = { title: 'Meetup', startsAt: '2026-12-25T19:00:00+07:00', capacity: 50 };
  let events: FakeEvents;
  let outbox: FakeOutbox;
  let uow: FakeUnitOfWork;
  let useCase: CreateEventUseCase;

  beforeEach(() => {
    events = new FakeEvents();
    outbox = new FakeOutbox();
    uow = new FakeUnitOfWork();
    useCase = new CreateEventUseCase(events, outbox, new FakeCache(), new FakeIds(), new FixedClock());
  });

  it('happy: an ACTIVE caller with the same token_version is in one FOR SHARE batch, then the event is stored', async () => {
    uow.users.set('u1', { id: 'u1', role: 'USER', status: 'ACTIVE', tokenVersion: 2 });
    const draft = useCase.prepare(input);
    await uow.write((tx) => useCase.execute(tx, { draft, userId: 'u1', requestId: 'r', actor: { id: 'u1', tokenVersion: 2 } }));
    expect(uow.lockedUsers).toEqual([{ ids: ['u1'], mode: 'share' }]);
    expect(events.rows.size).toBe(1);
  });

  it('negative: a caller disabled or with another token_version → UNAUTHENTICATED, no event, no outbox row', async () => {
    const draft = useCase.prepare(input);
    for (const row of [{ status: 'DISABLED' as const, tokenVersion: 2 }, { status: 'ACTIVE' as const, tokenVersion: 3 }]) {
      uow.users.set('u1', { id: 'u1', role: 'USER', ...row });
      await expect(uow.write((tx) => useCase.execute(tx, { draft, userId: 'u1', requestId: 'r', actor: { id: 'u1', tokenVersion: 2 } }))).rejects.toThrow(
        new DomainError('UNAUTHENTICATED'),
      );
    }
    expect(events.rows.size).toBe(0);
    expect(outbox.messages).toEqual([]);
  });

  it('edge: no actor (the admin route, re-checked in the admin batch) takes no user lock', async () => {
    const draft = useCase.prepare(input);
    await uow.write((tx) => useCase.execute(tx, { draft, userId: 'organizer', requestId: 'r' }));
    expect(uow.lockedUsers).toEqual([]);
  });
});
