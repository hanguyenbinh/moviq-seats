import { DomainError } from '../../../shared/domain/domain-error';
import { REDACTED } from '../audit';
import { CsvSpec } from '../csv';
import { AdminEventReads, EventRegistrationFilters, EventRegistrationRow } from '../event-reads';

/**
 * GET /admin/events/:id/registrations/export.csv (R§13): the list's filters, one `EXPORT` audit row on the event. An unknown
 * event is answered by the probe (404), before the first byte.
 */
export function registrationsCsvSpec(
  reads: AdminEventReads,
  p: { eventId: string; filters: EventRegistrationFilters; lang: 'en' | 'vi'; actorId: string; requestId: string },
): CsvSpec<EventRegistrationRow> {
  const { q, status } = p.filters;
  return {
    table: 'registrations',
    lang: p.lang,
    fileName: 'registrations.csv',
    probe: async (scope, limit) => {
      const n = await reads.countRegistrationsUpTo(scope, p.eventId, p.filters, limit);
      if (n === null) throw new DomainError('NOT_FOUND');
      return n;
    },
    slice: (scope, offset, limit) => reads.sliceRegistrations(scope, p.eventId, p.filters, offset, limit),
    cells: (r, labels) => [
      r.id,
      r.userId,
      r.userStatus === 'DELETED' ? labels.deleted : r.name,
      r.email,
      r.status,
      r.createdAt.toISOString(),
    ],
    audit: {
      actorId: p.actorId,
      action: 'EXPORT',
      targetType: 'event',
      targetId: p.eventId,
      before: null,
      after: {
        // The search text may be a name or an email: it never reaches the audit table.
        filters: { ...(q === undefined ? {} : { q: REDACTED }), ...(status ? { status } : {}) },
        lang: p.lang,
      },
      requestId: p.requestId,
    },
  };
}
