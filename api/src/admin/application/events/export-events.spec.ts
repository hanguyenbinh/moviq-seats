import { FakeAdminEventReads } from '../../../../test/support/fakes/admin';
import { FakeUnitOfWork } from '../../../../test/support/fakes';
import { REDACTED } from '../audit';
import { EventListRow, EventRegistrationRow } from '../event-reads';
import { eventsCsvSpec } from './export-events';
import { registrationsCsvSpec } from './export-registrations';

const now = new Date('2026-12-19T10:00:00.000Z');
const at = new Date('2026-12-02T00:00:00.000Z');
const event = (o: Partial<EventListRow> = {}): EventListRow => ({
  id: 'e1',
  title: 'Meetup',
  startsAt: new Date('2026-12-20T10:00:00Z'),
  capacity: 4,
  confirmedCount: 3,
  waitlistCount: 2,
  status: 'SCHEDULED',
  organizerId: 'o1',
  organizerName: 'Olga',
  createdAt: at,
  ...o,
});
const reg = (o: Partial<EventRegistrationRow> = {}): EventRegistrationRow => ({
  id: 'r1',
  userId: 'u1',
  name: 'Lan',
  email: 'lan@x.co',
  userStatus: 'ACTIVE',
  status: 'CONFIRMED',
  createdAt: at,
  ...o,
});
const labels = { columns: [], deleted: 'Deleted user' };

/** T100/T102: the events and registrations CSV (R§13): columns, the localized deleted label, the EXPORT audit row. */
describe('eventsCsvSpec', () => {
  const sort = { field: 'fillRate' as const, dir: 'desc' as const };
  const make = (reads: FakeAdminEventReads, filters = {}) => eventsCsvSpec(reads, { filters, sort, now, lang: 'en', actorId: 'a1', requestId: 'req-1' });

  it('happy: cells are id, title, ISO start, capacity, confirmed, waitlist, derived status, organizer, fill rate', () => {
    expect(make(new FakeAdminEventReads()).cells(event(), labels)).toEqual([
      'e1', 'Meetup', '2026-12-20T10:00:00.000Z', '4', '3', '2', 'upcoming', 'Olga', '0.75',
    ]);
  });

  it('edge: a DELETED organizer shows the localized label; a cancelled event shows cancelled', () => {
    const cells = make(new FakeAdminEventReads()).cells(event({ organizerName: null, status: 'CANCELLED' }), { columns: [], deleted: 'Đã xóa' });
    expect([cells[6], cells[7]]).toEqual(['cancelled', 'Đã xóa']);
  });

  it('happy: the audit row is EXPORT on events with the filters and sort; dates as ISO', () => {
    const spec = make(new FakeAdminEventReads(), { q: 'meet', status: 'past', from: at, to: now, full: true, hasWaitlist: false, organizerId: 'o1' });
    expect(spec.audit).toEqual({
      actorId: 'a1',
      action: 'EXPORT',
      targetType: 'events',
      targetId: null,
      before: null,
      after: {
        filters: { q: 'meet', status: 'past', from: at.toISOString(), to: now.toISOString(), organizerId: 'o1', full: true, hasWaitlist: false },
        sort: 'fillRate:desc',
        lang: 'en',
      },
      requestId: 'req-1',
    });
    expect([spec.table, spec.fileName, spec.lang]).toEqual(['events', 'events.csv', 'en']);
  });

  it('happy: probe and slice read through the filters, order and clock', async () => {
    const reads = new FakeAdminEventReads();
    reads.rows = [event()];
    const spec = make(reads);
    const scope = new FakeUnitOfWork().read();
    expect(await spec.probe(scope, 50001)).toBe(1);
    expect(await spec.slice(scope, 0, 1000)).toEqual(reads.rows);
  });
});

describe('registrationsCsvSpec', () => {
  const make = (reads: FakeAdminEventReads, filters = {}) =>
    registrationsCsvSpec(reads, { eventId: 'e1', filters, lang: 'en', actorId: 'a1', requestId: 'req-1' });

  it('happy: cells are id, user id, name, email, status, ISO date; a DELETED user shows the localized label', () => {
    const spec = make(new FakeAdminEventReads());
    expect(spec.cells(reg(), labels)).toEqual(['r1', 'u1', 'Lan', 'lan@x.co', 'CONFIRMED', '2026-12-02T00:00:00.000Z']);
    expect(spec.cells(reg({ userStatus: 'DELETED', name: 'Deleted user' }), { columns: [], deleted: 'Đã xóa' })[2]).toBe('Đã xóa');
  });

  it('happy: the audit row is EXPORT on the event; the search text is redacted (it may be a name or an email)', () => {
    const spec = make(new FakeAdminEventReads(), { q: 'lan@x.co', status: 'WAITLISTED' });
    expect(spec.audit).toEqual({
      actorId: 'a1',
      action: 'EXPORT',
      targetType: 'event',
      targetId: 'e1',
      before: null,
      after: { filters: { q: REDACTED, status: 'WAITLISTED' }, lang: 'en' },
      requestId: 'req-1',
    });
    expect([spec.table, spec.fileName]).toEqual(['registrations', 'registrations.csv']);
  });

  it('happy: probe and slice read the rows of the event', async () => {
    const reads = new FakeAdminEventReads();
    reads.regs.set('e1', { rows: [reg()], total: 1 });
    const spec = make(reads);
    const scope = new FakeUnitOfWork().read();
    expect(await spec.probe(scope, 50001)).toBe(1);
    expect(await spec.slice(scope, 0, 1000)).toEqual(reads.regs.get('e1')!.rows);
  });

  it('negative: an unknown event → NOT_FOUND from the probe, before any header (413 / 404 come before the first byte)', async () => {
    const spec = make(new FakeAdminEventReads());
    await expect(spec.probe(new FakeUnitOfWork().read(), 50001)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
