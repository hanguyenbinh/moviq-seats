import { AdminEventsWorld } from '../../../../test/support/fakes/admin';
import { DomainError } from '../../../shared/domain/domain-error';
import { UpdateEventUseCase } from './update-event.use-case';

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return (e as DomainError).code;
  }
  return 'none';
};

/** T089: PATCH /admin/events/:id — order 404 → 428 → 412 → 409 (R§12); capacity change promotes in the tx (R§6). */
describe('UpdateEventUseCase', () => {
  let w: AdminEventsWorld;
  let useCase: UpdateEventUseCase;
  const run = (id: string, input: { title?: unknown; startsAt?: unknown; capacity?: unknown }, ifMatch: number | null = 3) =>
    w.uow.write((tx) =>
      useCase.execute(tx, { id, ifMatch: ifMatch ?? undefined, patch: useCase.prepare(input), actor: w.actor, requestId: 'req-1' }),
    );

  beforeEach(() => {
    w = new AdminEventsWorld();
    useCase = new UpdateEventUseCase(w.uow, w.events, w.promote, w.outbox, w.audit, w.cache, w.clock);
    w.event('e1');
  });

  it('happy: title → details_version + 1, version + 1, EventUpdated, audit before/after, cache after commit; lock order event → actor', async () => {
    const res = await run('e1', { title: ' Renamed ' });
    expect(res).toEqual({ id: 'e1', promotedUserIds: [], changed: true });
    expect(w.events.rows.get('e1')).toMatchObject({ title: 'Renamed', detailsVersion: 4, version: 6 });
    expect(w.outbox.messages).toEqual([
      { type: 'EventUpdated', aggregateType: 'event', aggregateId: 'e1', data: {}, aggregateVersion: 6, correlationId: 'req-1' },
    ]);
    expect(w.auditRepo.rows).toEqual([
      expect.objectContaining({
        action: 'EVENT_UPDATE',
        targetType: 'event',
        targetId: 'e1',
        before: { title: 'Event e1', startsAt: '2026-12-20T10:00:00.000Z', capacity: 2 },
        after: { title: 'Renamed', startsAt: '2026-12-20T10:00:00.000Z', capacity: 2 },
      }),
    ]);
    expect(w.cache.store.get('event:e1')?.floor).toBe(6);
    expect(w.cache.counters.get('events:gen')).toBe(1);
    expect(w.uow.lockLog).toEqual(['events:e1', 'users:a1']);
    expect(w.uow.lockedUsers).toEqual([{ ids: ['a1'], mode: 'share' }]);
  });

  it('happy: capacity + 120 with 150 waiting → 50 promoted in the tx (CAPACITY_INCREASE, no freed_by), the rest left to the sweeper', async () => {
    w.event('e1', { capacity: 2, confirmedCount: 2, waitlistCount: 150, nextSeq: 200 });
    for (let i = 1; i <= 150; i++) w.reg(`w${i}`, `u${i}`, 'WAITLISTED', i + 2);
    const res = await run('e1', { capacity: 122 });
    expect(res.promotedUserIds).toHaveLength(50);
    expect(res.promotedUserIds[0]).toBe('u1');
    expect(w.events.rows.get('e1')).toMatchObject({ capacity: 122, confirmedCount: 52, waitlistCount: 100, version: 6, detailsVersion: 4 });
    expect(w.regs.promotions).toHaveLength(50);
    expect(w.regs.promotions[0]).toMatchObject({ eventId: 'e1', registrationId: 'w1', freedByRegistrationId: null, reason: 'CAPACITY_INCREASE' });
    expect(w.outbox.types().filter((t) => t === 'RegistrationPromoted')).toHaveLength(50);
    expect(w.outbox.types()[0]).toBe('EventUpdated');
    expect(w.regs.rows.get('w51')?.status).toBe('WAITLISTED');
  });

  it('edge: candidates are read before the one user batch (actor + candidates, FOR SHARE, id order), the event lock first (R§4)', async () => {
    w.event('e1', { capacity: 1, confirmedCount: 1, waitlistCount: 2 });
    w.reg('w1', 'u1', 'WAITLISTED', 2);
    w.reg('w2', 'u2', 'WAITLISTED', 3);
    await run('e1', { capacity: 2 });
    expect(w.uow.lockLog).toEqual(['events:e1', 'candidates:e1:51', 'users:a1,u1,u2']);
    expect(w.uow.lockedUsers).toEqual([{ ids: ['a1', 'u1', 'u2'], mode: 'share' }]);
  });

  it('edge: a DELETED waitlisted user is cancelled on the way (USER_DELETED) and the next one is promoted', async () => {
    w.event('e1', { capacity: 1, confirmedCount: 1, waitlistCount: 2 });
    w.reg('w1', 'u1', 'WAITLISTED', 2);
    w.reg('w2', 'u2', 'WAITLISTED', 3);
    w.user('u1', { status: 'DELETED' });
    const res = await run('e1', { capacity: 2 });
    expect(res.promotedUserIds).toEqual(['u2']);
    expect(w.regs.rows.get('w1')).toMatchObject({ status: 'CANCELLED', cancelledBy: 'USER_DELETED' });
  });

  it('edge: a candidate whose user row is not in the lock result counts as DELETED (R§6 walk), like in "free a seat"', async () => {
    w.event('e1', { capacity: 1, confirmedCount: 1, waitlistCount: 1 });
    w.reg('w1', 'u1', 'WAITLISTED', 2);
    w.uow.users.delete('u1');
    const res = await run('e1', { capacity: 2 });
    expect(res.promotedUserIds).toEqual([]);
    expect(w.regs.rows.get('w1')).toMatchObject({ status: 'CANCELLED', cancelledBy: 'USER_DELETED' });
  });

  it('edge: capacity up with an empty waitlist reads no candidates', async () => {
    await run('e1', { capacity: 10 });
    expect(w.uow.lockLog).toEqual(['events:e1', 'users:a1']);
    expect(w.events.rows.get('e1')).toMatchObject({ capacity: 10, version: 6 });
  });

  it('negative: capacity below confirmed → CAPACITY_BELOW_CONFIRMED with params.confirmed; nothing written', async () => {
    try {
      await run('e1', { capacity: 1 });
      throw new Error('expected a throw');
    } catch (e) {
      expect(e).toMatchObject({ code: 'CAPACITY_BELOW_CONFIRMED', params: { confirmed: 2 } });
    }
    expect([w.outbox.messages.length, w.auditRepo.rows.length]).toEqual([0, 0]);
    expect(w.events.rows.get('e1')).toMatchObject({ capacity: 2, version: 5 });
  });

  it('negative: check order 404 → 428 → 412 → 409', async () => {
    expect(await codeOf(run('nope', { title: 'x' }, null))).toBe('NOT_FOUND');
    expect(await codeOf(run('e1', { title: 'x' }, null))).toBe('PRECONDITION_REQUIRED');
    expect(await codeOf(run('e1', { title: 'x' }, 2))).toBe('VERSION_CONFLICT');
    w.event('e1', { status: 'CANCELLED' });
    expect(await codeOf(run('e1', { title: 'x' }, 2))).toBe('VERSION_CONFLICT');
    expect(await codeOf(run('e1', { title: 'x' }, 3))).toBe('EVENT_CANCELLED');
    w.event('e1', { startsAt: new Date('2026-12-19T09:00:00Z') });
    expect(await codeOf(run('e1', { title: 'x' }, 3))).toBe('EVENT_STARTED');
    expect(w.auditRepo.rows).toEqual([]);
  });

  it('negative: the actor is re-checked under the lock → UNAUTHENTICATED, nothing written', async () => {
    w.user('a1', { role: 'ADMIN', tokenVersion: 2 });
    expect(await codeOf(run('e1', { title: 'x' }))).toBe('UNAUTHENTICATED');
    expect(w.events.rows.get('e1')).toMatchObject({ title: 'Event e1', version: 5 });
  });

  it('edge: a patch equal to the stored values is a success without a change: no version, outbox, audit or cache write', async () => {
    const res = await run('e1', { title: 'Event e1', capacity: 2 });
    expect(res).toEqual({ id: 'e1', promotedUserIds: [], changed: false });
    expect([w.outbox.messages.length, w.auditRepo.rows.length, w.cache.counters.size, w.cache.store.size]).toEqual([0, 0, 0, 0]);
    expect(w.events.rows.get('e1')).toMatchObject({ version: 5, detailsVersion: 3 });
  });

  it('validation: empty patch, bad fields and a start in the past fail before any lock (prepare)', () => {
    expect(() => useCase.prepare({})).toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED' }));
    expect(() => useCase.prepare({ capacity: 0 })).toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED' }));
    expect(() => useCase.prepare({ startsAt: '2026-12-19T09:00:00Z' })).toThrow(expect.objectContaining({ code: 'START_IN_PAST' }));
    expect(w.uow.lockLog).toEqual([]);
  });
});
