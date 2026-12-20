import { FakeUnitOfWork } from '../../../test/support/fakes';
import { FakeNotifications } from '../../../test/support/fakes/notifications';
import { ListNotificationsQuery } from './list-notifications.query';

const T = (n: number): Date => new Date(Date.UTC(2026, 11, 19, 10, 0, n));

/** T105 (query side): list order, cursor, unread and ETag (R§8; contracts/api.md). */
describe('ListNotificationsQuery', () => {
  let repo: FakeNotifications;
  let query: ListNotificationsQuery;

  const add = (id: string, userId: string, at: Date, readAt: Date | null = null) =>
    repo.rows.push({
      id,
      userId,
      eventId: 'e1',
      kind: 'CONFIRMED',
      messageKey: 'notifications.confirmed',
      params: { eventTitle: 'T', startsAt: 'x' },
      occurredAt: at,
      readAt,
    });

  beforeEach(() => {
    repo = new FakeNotifications();
    query = new ListNotificationsQuery(new FakeUnitOfWork(), repo);
  });

  it('happy: newest first, ties by id desc; unread counts only the caller; ETag = newest occurred_at, newest id, unread', async () => {
    add('a', 'u1', T(1));
    add('b', 'u1', T(3), T(4));
    add('c', 'u1', T(3));
    add('z', 'u2', T(9));
    const page = await query.execute('u1', undefined, 50);
    expect(page.items.map((i) => i.id)).toEqual(['c', 'b', 'a']);
    expect(page.unread).toBe(2);
    expect(page.next).toBeNull();
    expect(page.etag).toBe(`"${T(3).toISOString()}-c-2"`);
  });

  it('edge: a full page has a next key = the last item; the next call continues after it with no gap or repeat', async () => {
    add('a', 'u1', T(1));
    add('b', 'u1', T(3));
    add('c', 'u1', T(3));
    const first = await query.execute('u1', undefined, 2);
    expect(first.items.map((i) => i.id)).toEqual(['c', 'b']);
    expect(first.next).toEqual({ at: T(3).toISOString(), id: 'b' });
    const second = await query.execute('u1', first.next!, 2);
    expect(second.items.map((i) => i.id)).toEqual(['a']);
    expect(second.next).toBeNull();
  });

  it('edge: exactly `limit` rows → no next key', async () => {
    add('a', 'u1', T(1));
    add('b', 'u1', T(2));
    expect((await query.execute('u1', undefined, 2)).next).toBeNull();
  });

  it('edge: no rows → empty page, unread 0, a stable ETag', async () => {
    const page = await query.execute('u1', undefined, 50);
    expect(page).toEqual({ items: [], next: null, unread: 0, etag: '"0-0-0"' });
  });

  it('edge: marking a row read changes the ETag (unread moves)', async () => {
    add('a', 'u1', T(1));
    const before = (await query.execute('u1', undefined, 50)).etag;
    repo.rows[0].readAt = T(5);
    expect((await query.execute('u1', undefined, 50)).etag).not.toBe(before);
  });
});
