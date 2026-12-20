import { Clock } from '../../shared/application/clock';
import { UnitOfWork } from '../../shared/application/unit-of-work';
import { isStarted } from './event-presenter';
import { CursorArg, EventCachePort, EventReads, ListRow, Page } from './event-reads';
import { SummaryBatch } from './summary-batch';

export type EventListKey = { startsAt: string; id: string };

export interface EventListItem {
  id: string;
  title: string;
  startsAt: string;
  capacity: number;
  seatsLeft: number;
  organizerName: string;
}

/** GET /events (US3): cached ids + static fields; seats and organizer from each event summary (R§9). */
export class ListEventsQuery {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly reads: EventReads,
    private readonly cache: EventCachePort,
    private readonly clock: Clock,
  ) {}

  async execute(cursor: CursorArg<EventListKey>, limit: number): Promise<Page<EventListItem, EventListKey>> {
    const page = (await this.cache.list<EventListKey>(`${cursor.raw}:${limit}`, () =>
      this.uow.readSnapshot(async (s) => {
        const rows = await this.reads.upcoming(s, this.clock.now(), cursor.after, limit + 1);
        const items = rows.slice(0, limit);
        const last = items[items.length - 1];
        return { items, next: rows.length > limit && last ? { startsAt: last.startsAt, id: last.id } : null };
      }),
    )) as Page<ListRow, EventListKey>;
    const now = this.clock.now();
    // Every cache miss of the page loads through one batched read (one snapshot tx), not one tx per row (R§9, read pool of 10).
    const batch = new SummaryBatch(
      page.items.length,
      (ids) => this.uow.readSnapshot((s) => this.reads.summaries(s, ids)),
      (id) => this.uow.readSnapshot((s) => this.reads.summary(s, id)),
    );
    const rows = await Promise.all(
      page.items.map(async (row) => {
        const summary = await this.cache.summary(row.id, () => batch.load(row.id)).finally(() => batch.settle(row.id));
        // A cached page may hold an event that has since started or been cancelled: leave it out.
        if (!summary || summary.data.status !== 'SCHEDULED' || isStarted(summary.data.startsAt, now)) return null;
        const d = summary.data;
        return { id: d.id, title: d.title, startsAt: d.startsAt, capacity: d.capacity, seatsLeft: Math.max(0, d.capacity - d.confirmedCount), organizerName: d.organizerName };
      }),
    );
    return { items: rows.filter((r): r is EventListItem => r !== null), next: page.next };
  }
}
