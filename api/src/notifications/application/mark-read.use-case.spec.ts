import { FakeUnitOfWork, FixedClock } from '../../../test/support/fakes';
import { FakeNotifications } from '../../../test/support/fakes/notifications';
import { MarkReadUseCase } from './mark-read.use-case';

/** T105 (mark read): scoped to the caller (R§8; OWASP API1). */
describe('MarkReadUseCase', () => {
  let repo: FakeNotifications;
  let clock: FixedClock;
  let useCase: MarkReadUseCase;

  const add = (id: string, userId: string, readAt: Date | null = null) =>
    repo.rows.push({ id, userId, eventId: 'e1', kind: 'PROMOTED', messageKey: 'k', params: {}, occurredAt: new Date(), readAt });

  beforeEach(() => {
    repo = new FakeNotifications();
    clock = new FixedClock();
    useCase = new MarkReadUseCase(new FakeUnitOfWork(), repo, clock);
  });

  it('happy: ids absent (null) → every unread row of the caller; others untouched; returns the count', async () => {
    add('a', 'u1');
    add('b', 'u1');
    add('x', 'u2');
    expect(await useCase.execute({ userId: 'u1', ids: null })).toBe(2);
    expect(repo.rows.map((r) => [r.id, r.readAt])).toEqual([
      ['a', clock.now()],
      ['b', clock.now()],
      ['x', null],
    ]);
  });

  it('happy: listed ids → only those rows', async () => {
    add('a', 'u1');
    add('b', 'u1');
    expect(await useCase.execute({ userId: 'u1', ids: ['a'] })).toBe(1);
    expect(repo.rows.map((r) => r.readAt === null)).toEqual([false, true]);
  });

  it("negative: another user's id → 0 rows changed", async () => {
    add('x', 'u2');
    expect(await useCase.execute({ userId: 'u1', ids: ['x'] })).toBe(0);
    expect(repo.rows[0].readAt).toBeNull();
  });

  it('edge: an already-read row keeps its first read time', async () => {
    const first = new Date('2026-12-01T00:00:00Z');
    add('a', 'u1', first);
    expect(await useCase.execute({ userId: 'u1', ids: ['a'] })).toBe(0);
    expect(repo.rows[0].readAt).toEqual(first);
  });
});
