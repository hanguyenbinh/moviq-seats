import { Clock } from '../../shared/application/clock';
import { UnitOfWork } from '../../shared/application/unit-of-work';
import { DomainError } from '../../shared/domain/domain-error';
import { etagOf, PublicEvent, presentEvent } from './event-presenter';
import { EventCachePort, EventReads } from './event-reads';

/** GET /events/:id (US3): cached summary; `minVersion` never accepts older data (R§9 read-your-writes). */
export class GetEventQuery {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly reads: EventReads,
    private readonly cache: EventCachePort,
    private readonly clock: Clock,
  ) {}

  async execute(id: string, minVersion?: number): Promise<{ body: PublicEvent; etag: string }> {
    const entry = await this.cache.summary(id, () => this.uow.readSnapshot((s) => this.reads.summary(s, id)), { minVersion });
    if (!entry) throw new DomainError('NOT_FOUND');
    const body = presentEvent(entry.data, this.clock.now());
    // A stale entry carries its own version in the tag (R§9 SWR).
    return { body, etag: etagOf(body.version, body.started) };
  }
}
