import { FakeAdminEventReads } from '../../../../test/support/fakes/admin';
import { FakeUnitOfWork, FixedClock } from '../../../../test/support/fakes';
import { DomainError } from '../../../shared/domain/domain-error';
import { EventDetailRow, EventListRow, EventRegistrationRow } from '../event-reads';
import { AdminGetEventQuery } from './get-event.query';
import { ListEventRegistrationsQuery } from './list-event-registrations.query';
import { AdminListEventsQuery } from './list-events.query';
import { ListPromotionsQuery } from './list-promotions.query';
import { presentAdminEvent, statusOf } from './present-event';

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return (e as DomainError).code;
  }
  return 'none';
};

const row = (o: Partial<EventListRow> = {}): EventListRow => ({
  id: 'e1',
  title: 'Meetup',
  startsAt: new Date('2026-12-20T10:00:00Z'),
  capacity: 4,
  confirmedCount: 3,
  waitlistCount: 2,
  status: 'SCHEDULED',
  organizerId: 'o1',
  organizerName: 'Olga',
  createdAt: new Date('2026-12-01T00:00:00Z'),
  ...o,
});

/** T101: admin events queries (contracts/api.md §Admin; R§13 derived status, deleted users as `name: null`). */
describe('admin events queries', () => {
  const uow = new FakeUnitOfWork();
  const clock = new FixedClock();
  let reads: FakeAdminEventReads;
  beforeEach(() => {
    reads = new FakeAdminEventReads();
  });

  describe('statusOf', () => {
    it('cancelled wins, then past once now >= starts_at, else upcoming', () => {
      const now = clock.now();
      expect(statusOf({ status: 'CANCELLED', startsAt: new Date('2026-12-30T00:00:00Z') }, now)).toBe('cancelled');
      expect(statusOf({ status: 'CANCELLED', startsAt: new Date('2026-12-01T00:00:00Z') }, now)).toBe('cancelled');
      expect(statusOf({ status: 'SCHEDULED', startsAt: new Date('2026-12-19T10:00:00Z') }, now)).toBe('past');
      expect(statusOf({ status: 'SCHEDULED', startsAt: new Date('2026-12-19T10:00:01Z') }, now)).toBe('upcoming');
    });
  });

  describe('presentAdminEvent', () => {
    it('happy: the contract fields with ISO start and fillRate = confirmed / capacity; no email', () => {
      expect(presentAdminEvent(row(), clock.now())).toEqual({
        id: 'e1',
        title: 'Meetup',
        startsAt: '2026-12-20T10:00:00.000Z',
        capacity: 4,
        confirmedCount: 3,
        waitlistCount: 2,
        status: 'upcoming',
        organizerId: 'o1',
        organizerName: 'Olga',
        fillRate: 0.75,
      });
    });

    it('edge: a DELETED organizer has organizerName null', () => {
      expect(presentAdminEvent(row({ organizerName: null }), clock.now())).toMatchObject({ organizerName: null });
    });
  });

  describe('AdminListEventsQuery', () => {
    it('happy: a page {items, page, pageSize, total}; the parameters and the clock reach the reads', async () => {
      reads.rows = [row(), row({ id: 'e2', status: 'CANCELLED' })];
      const params = { filters: { q: 'meet' }, sort: { field: 'fillRate' as const, dir: 'desc' as const }, page: 2, pageSize: 50 };
      const res = (await new AdminListEventsQuery(uow, reads, clock).execute(params)) as { items: Array<{ id: string; status: string }> };
      expect(res).toMatchObject({ page: 2, pageSize: 50, total: 42 });
      expect(res.items.map((i) => [i.id, i.status])).toEqual([['e1', 'upcoming'], ['e2', 'cancelled']]);
      expect(reads.listCalls).toEqual([{ params, now: clock.now() }]);
    });
  });

  describe('AdminGetEventQuery', () => {
    const detail = (o: Partial<EventDetailRow> = {}): EventDetailRow => ({ ...row(), version: 8, detailsVersion: 3, ...o });

    it('happy: the event with version and detailsVersion; ETag "<detailsVersion>"', async () => {
      reads.details.set('e1', detail());
      const res = await new AdminGetEventQuery(uow, reads, clock).execute('e1');
      expect(res.etag).toBe('"3"');
      expect(res.body).toMatchObject({ id: 'e1', version: 8, detailsVersion: 3, status: 'upcoming', fillRate: 0.75 });
    });

    it('negative: unknown → NOT_FOUND', async () => {
      expect(await codeOf(new AdminGetEventQuery(uow, reads, clock).execute('nope'))).toBe('NOT_FOUND');
    });

    it('afterUpdate: {event, promotedUserIds, promotedNames} with the names read again; a deleted user has no name', async () => {
      reads.details.set('e1', detail());
      reads.names.set('u1', { name: 'Lan', status: 'ACTIVE' });
      reads.names.set('u2', { name: 'Deleted user', status: 'DELETED' });
      const res = await new AdminGetEventQuery(uow, reads, clock).afterUpdate('e1', ['u1', 'u2']);
      expect(res).toEqual({
        event: expect.objectContaining({ id: 'e1', version: 8, detailsVersion: 3 }),
        promotedUserIds: ['u1', 'u2'],
        promotedNames: ['Lan', null],
      });
    });

    it('afterUpdate: no promotions → empty arrays; unknown event → NOT_FOUND', async () => {
      reads.details.set('e1', detail());
      expect(await new AdminGetEventQuery(uow, reads, clock).afterUpdate('e1', [])).toMatchObject({ promotedUserIds: [], promotedNames: [] });
      expect(await codeOf(new AdminGetEventQuery(uow, reads, clock).afterUpdate('nope', []))).toBe('NOT_FOUND');
    });
  });

  describe('ListEventRegistrationsQuery', () => {
    const reg = (o: Partial<EventRegistrationRow> = {}): EventRegistrationRow => ({
      id: 'r1',
      userId: 'u1',
      name: 'Lan',
      email: 'lan@seats.test',
      userStatus: 'ACTIVE',
      status: 'WAITLISTED',
      position: 2,
      createdAt: new Date('2026-12-02T00:00:00Z'),
      ...o,
    });

    it('happy: the contract fields incl. email and position; page meta from the params', async () => {
      reads.regs.set('e1', { rows: [reg()], total: 1 });
      const res = await new ListEventRegistrationsQuery(uow, reads).execute('e1', { page: 1, pageSize: 20 });
      expect(res).toEqual({
        items: [{ id: 'r1', userId: 'u1', name: 'Lan', email: 'lan@seats.test', status: 'WAITLISTED', position: 2, createdAt: '2026-12-02T00:00:00.000Z' }],
        page: 1,
        pageSize: 20,
        total: 1,
      });
    });

    it('edge: a DELETED user is {name: null, deleted: true}; a row without position has none', async () => {
      reads.regs.set('e1', { rows: [reg({ userStatus: 'DELETED', name: 'Deleted user', status: 'CONFIRMED', position: undefined })], total: 1 });
      const res = (await new ListEventRegistrationsQuery(uow, reads).execute('e1', { page: 1, pageSize: 20 })) as { items: object[] };
      expect(res.items[0]).toEqual(expect.objectContaining({ name: null, deleted: true, status: 'CONFIRMED' }));
      expect(res.items[0]).not.toHaveProperty('position');
    });

    it('negative: unknown event → NOT_FOUND', async () => {
      expect(await codeOf(new ListEventRegistrationsQuery(uow, reads).execute('nope', { page: 1, pageSize: 20 }))).toBe('NOT_FOUND');
    });
  });

  describe('ListPromotionsQuery', () => {
    it('happy: {registrationId, name, reason, createdAt}; a deleted user has no name', async () => {
      reads.promos.set('e1', {
        rows: [
          { registrationId: 'r1', name: 'Lan', userStatus: 'ACTIVE', reason: 'CAPACITY_INCREASE', createdAt: new Date('2026-12-02T00:00:00Z') },
          { registrationId: 'r2', name: 'Deleted user', userStatus: 'DELETED', reason: 'SWEEPER', createdAt: new Date('2026-12-03T00:00:00Z') },
        ],
        total: 7,
      });
      expect(await new ListPromotionsQuery(uow, reads).execute('e1', { page: 2, pageSize: 20 })).toEqual({
        items: [
          { registrationId: 'r1', name: 'Lan', reason: 'CAPACITY_INCREASE', createdAt: '2026-12-02T00:00:00.000Z' },
          { registrationId: 'r2', name: null, deleted: true, reason: 'SWEEPER', createdAt: '2026-12-03T00:00:00.000Z' },
        ],
        page: 2,
        pageSize: 20,
        total: 7,
      });
    });

    it('negative: unknown event → NOT_FOUND', async () => {
      expect(await codeOf(new ListPromotionsQuery(uow, reads).execute('nope', { page: 1, pageSize: 20 }))).toBe('NOT_FOUND');
    });
  });
});
