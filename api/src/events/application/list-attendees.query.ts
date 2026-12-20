import { UnitOfWork } from '../../shared/application/unit-of-work';
import { DomainError } from '../../shared/domain/domain-error';
import { CursorArg, EventCachePort, EventReads, Page } from './event-reads';

export type AttendeeKey = { at: string; id: string };

/** GET /events/:id/attendees (US3): names by confirmed time; cached per event version (R§9). */
export class ListAttendeesQuery {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly reads: EventReads,
    private readonly cache: EventCachePort,
  ) {}

  async execute(eventId: string, cursor: CursorArg<AttendeeKey>, limit: number): Promise<Page<{ name: string | null; deleted?: true }, AttendeeKey>> {
    const summary = await this.cache.summary(eventId, () => this.uow.readSnapshot((s) => this.reads.summary(s, eventId)));
    if (!summary) throw new DomainError('NOT_FOUND');
    return this.cache.page(eventId, summary.data.version, 'attendees', `${cursor.raw}:${limit}`, () =>
      this.uow.readSnapshot(async (s) => {
        const rows = await this.reads.attendees(s, eventId, cursor.after, limit + 1);
        const items = rows.slice(0, limit);
        const last = items[items.length - 1];
        return {
          items: items.map((r) => ({ name: r.name, ...(r.deleted ? { deleted: true as const } : {}) })),
          next: rows.length > limit && last ? { at: last.confirmedAt, id: last.registrationId } : null,
        };
      }),
    );
  }
}
