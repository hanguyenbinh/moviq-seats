import { AdminEventsWorld } from '../../../../test/support/fakes/admin';
import { CreateEventUseCase } from '../../../events/application/create-event.use-case';
import { DomainError } from '../../../shared/domain/domain-error';
import { AdminCreateEventUseCase } from './admin-create-event.use-case';

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return (e as DomainError).code;
  }
  return 'none';
};

/** T089: POST /admin/events — organizer must be ACTIVE and is in the user lock batch (R§4 target re-check, R§13). */
describe('AdminCreateEventUseCase', () => {
  let w: AdminEventsWorld;
  let useCase: AdminCreateEventUseCase;
  const input = { title: ' Launch ', startsAt: '2026-12-25T10:00:00Z', capacity: 30 };
  const run = (organizerId: string, body: typeof input = input) =>
    w.uow.write((tx) => useCase.execute(tx, { draft: useCase.prepare(body), organizerId, actor: w.actor, requestId: 'req-1' }));

  beforeEach(() => {
    w = new AdminEventsWorld();
    useCase = new AdminCreateEventUseCase(w.uow, w.users, new CreateEventUseCase(w.events, w.outbox, w.cache, w.ids, w.clock), w.audit);
    w.user('o1');
  });

  it('happy: the event belongs to the organizer; EventCreated; audit EVENT_CREATE; events:gen after commit; one batch actor + organizer', async () => {
    const res = await run('o1');
    expect(res).toEqual({ id: expect.any(String), version: 1 });
    expect(w.events.rows.get(res.id)).toMatchObject({ title: 'Launch', capacity: 30, createdBy: 'o1', status: 'SCHEDULED', version: 1 });
    expect(w.outbox.types()).toEqual(['EventCreated']);
    expect(w.auditRepo.rows).toEqual([
      expect.objectContaining({
        action: 'EVENT_CREATE',
        actorId: 'a1',
        targetType: 'event',
        targetId: res.id,
        before: null,
        after: { title: 'Launch', startsAt: '2026-12-25T10:00:00.000Z', capacity: 30, organizerId: 'o1' },
        requestId: 'req-1',
      }),
    ]);
    expect(w.cache.counters.get('events:gen')).toBe(1);
    expect(w.uow.lockedUsers).toEqual([{ ids: ['a1', 'o1'], mode: 'share' }]);
  });

  it('edge: the admin as the organizer → a batch of one row', async () => {
    await run('a1');
    expect(w.uow.lockedUsers).toEqual([{ ids: ['a1'], mode: 'share' }]);
  });

  it('negative: unknown organizer → NOT_FOUND before any lock; nothing written', async () => {
    expect(await codeOf(run('nobody'))).toBe('NOT_FOUND');
    expect(w.uow.lockedUsers).toEqual([]);
    expect(w.events.rows.size).toBe(0);
    expect(w.auditRepo.rows).toEqual([]);
  });

  it('negative: DISABLED or DELETED organizer → USER_NOT_ACTIVE; no event, no outbox, no audit', async () => {
    w.user('o2', { status: 'DISABLED' });
    w.user('o3', { status: 'DELETED' });
    expect(await codeOf(run('o2'))).toBe('USER_NOT_ACTIVE');
    expect(await codeOf(run('o3'))).toBe('USER_NOT_ACTIVE');
    expect([w.events.rows.size, w.outbox.messages.length, w.auditRepo.rows.length]).toEqual([0, 0, 0]);
  });

  it('negative: the actor is re-checked under the lock (disabled, not ADMIN, wrong tv) → UNAUTHENTICATED', async () => {
    w.user('a1', { status: 'DISABLED', role: 'ADMIN' });
    expect(await codeOf(run('o1'))).toBe('UNAUTHENTICATED');
    w.user('a1', { role: 'USER' });
    expect(await codeOf(run('o1'))).toBe('UNAUTHENTICATED');
    w.user('a1', { role: 'ADMIN', tokenVersion: 2 });
    expect(await codeOf(run('o1'))).toBe('UNAUTHENTICATED');
    expect(w.events.rows.size).toBe(0);
  });

  it('validation: bad title → VALIDATION_FAILED; a start in the past → START_IN_PAST (before any claim)', () => {
    expect(() => useCase.prepare({ ...input, title: '   ' })).toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED' }));
    expect(() => useCase.prepare({ ...input, startsAt: '2026-12-19T10:00:00Z' })).toThrow(expect.objectContaining({ code: 'START_IN_PAST' }));
  });
});
