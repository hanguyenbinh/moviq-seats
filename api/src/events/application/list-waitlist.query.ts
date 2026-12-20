import { UnitOfWork } from '../../shared/application/unit-of-work';
import { DomainError } from '../../shared/domain/domain-error';
import { CursorArg, EventCachePort, EventReads, Page } from './event-reads';

export type WaitlistKey = { seq: number };

/** GET /events/:id/waitlist (US3): names by seq; position = 1 + waitlisted with a lower seq (R§6). */
export class ListWaitlistQuery {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly reads: EventReads,
    private readonly cache: EventCachePort,
  ) {}

  async execute(
    eventId: string,
    cursor: CursorArg<WaitlistKey>,
    limit: number,
  ): Promise<Page<{ name: string | null; deleted?: true; position: number }, WaitlistKey>> {
    const summary = await this.cache.summary(eventId, () => this.uow.readSnapshot((s) => this.reads.summary(s, eventId)));
    if (!summary) throw new DomainError('NOT_FOUND');
    return this.cache.page(eventId, summary.data.version, 'waitlist', `${cursor.raw}:${limit}`, () =>
      this.uow.readSnapshot(async (s) => {
        const rows = await this.reads.waitlist(s, eventId, cursor.after?.seq, limit + 1);
        const items = rows.slice(0, limit);
        const base = items.length ? await this.reads.waitlistedBefore(s, eventId, items[0].seq) : 0;
        const last = items[items.length - 1];
        return {
          items: items.map((r, i) => ({ name: r.name, ...(r.deleted ? { deleted: true as const } : {}), position: base + i + 1 })),
          next: rows.length > limit && last ? { seq: last.seq } : null,
        };
      }),
    );
  }
}
