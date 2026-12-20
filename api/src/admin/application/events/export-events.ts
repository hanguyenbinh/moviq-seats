import { CsvSpec } from '../csv';
import { AdminEventReads, EventFilters, EventListRow, EventSort } from '../event-reads';
import { statusOf } from '../queries/present-event';

/**
 * GET /admin/events/export.csv (R§13): the list's filters and order, one `EXPORT` audit row. The search text matches an
 * event title (no name or email), so it is kept in the audit row.
 */
export function eventsCsvSpec(
  reads: AdminEventReads,
  p: { filters: EventFilters; sort: EventSort; now: Date; lang: 'en' | 'vi'; actorId: string; requestId: string },
): CsvSpec<EventListRow> {
  const { q, status, from, to, organizerId, full, hasWaitlist } = p.filters;
  return {
    table: 'events',
    lang: p.lang,
    fileName: 'events.csv',
    probe: (scope, limit) => reads.countUpTo(scope, p.filters, p.now, limit),
    slice: (scope, offset, limit) => reads.slice(scope, p.filters, p.sort, p.now, offset, limit),
    cells: (r, labels) => [
      r.id,
      r.title,
      r.startsAt.toISOString(),
      String(r.capacity),
      String(r.confirmedCount),
      String(r.waitlistCount),
      statusOf(r, p.now),
      r.organizerName ?? labels.deleted,
      String(r.confirmedCount / r.capacity),
    ],
    audit: {
      actorId: p.actorId,
      action: 'EXPORT',
      targetType: 'events',
      targetId: null,
      before: null,
      after: {
        filters: {
          ...(q === undefined ? {} : { q }),
          ...(status ? { status } : {}),
          ...(from ? { from: from.toISOString() } : {}),
          ...(to ? { to: to.toISOString() } : {}),
          ...(organizerId ? { organizerId } : {}),
          ...(full === undefined ? {} : { full }),
          ...(hasWaitlist === undefined ? {} : { hasWaitlist }),
        },
        sort: `${p.sort.field}:${p.sort.dir}`,
        lang: p.lang,
      },
      requestId: p.requestId,
    },
  };
}
