import { Clock } from '../../shared/application/clock';
import { UnitOfWork } from '../../shared/application/unit-of-work';
import { DomainError } from '../../shared/domain/domain-error';
import { etagOf, isStarted } from './event-presenter';
import { EventReads, RegistrationStatus } from './event-reads';

export type MyStatus = { status: null } | { status: 'CONFIRMED' } | { status: 'WAITLISTED'; position: number };

/** GET /events/:id/me (US3.2): never cached; version, row and position from one snapshot (R§9). */
export class GetMyStatusQuery {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly reads: EventReads,
    private readonly clock: Clock,
  ) {}

  async execute(eventId: string, userId: string): Promise<{ body: MyStatus; etag: string }> {
    const r = await this.uow.readSnapshot(async (s) => {
      const head = await this.reads.head(s, eventId);
      if (!head) return null;
      const mine = await this.reads.myRegistration(s, eventId, userId);
      const before = mine?.status === 'WAITLISTED' ? await this.reads.waitlistedBefore(s, eventId, mine.seq) : 0;
      return { head, mine, before };
    });
    if (!r) throw new DomainError('NOT_FOUND');
    return { body: toBody(r.mine?.status, r.before), etag: etagOf(r.head.version, isStarted(r.head.startsAt, this.clock.now())) };
  }
}

function toBody(status: RegistrationStatus | undefined, before: number): MyStatus {
  if (status === 'CONFIRMED') return { status };
  if (status === 'WAITLISTED') return { status, position: before + 1 };
  return { status: null };
}
