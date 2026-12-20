import { ActorClaim, lockWithActor } from '../../shared/application/actor-check';
import { CachePort } from '../../shared/application/cache';
import { Clock } from '../../shared/application/clock';
import { IdGenerator } from '../../shared/application/id-generator';
import { OutboxWriter } from '../../shared/application/outbox';
import { Tx } from '../../shared/application/unit-of-work';
import { Event, EventDraft, validateNewEvent } from '../domain/event';
import { EventRepository } from './event.repository';

/** POST /events (FR-005): validated before the idempotency claim (R§3), written in the runner's tx. */
export class CreateEventUseCase {
  constructor(
    private readonly events: EventRepository,
    private readonly outbox: OutboxWriter,
    private readonly cache: CachePort,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  prepare(input: { title: unknown; startsAt: unknown; capacity: unknown }): EventDraft {
    return validateNewEvent(input, this.clock.now());
  }

  /**
   * `actor`: the signed-in caller creating the event for themself; re-checked in the user lock batch (R§4, 401). The admin
   * route passes none: its admin and the organizer are already re-checked in the admin batch (`lockAdminSet`).
   */
  async execute(
    tx: Tx,
    { draft, userId, requestId, actor }: { draft: EventDraft; userId: string; requestId: string; actor?: ActorClaim },
  ): Promise<Event> {
    if (actor) await lockWithActor(tx, actor, [], 'share');
    const event = Event.create({ id: this.ids.next(), createdBy: userId, ...draft });
    await this.events.insert(tx, event);
    const s = event.snapshot();
    await this.outbox.append(tx, {
      type: 'EventCreated',
      aggregateType: 'event',
      aggregateId: s.id,
      data: {},
      aggregateVersion: s.version,
      correlationId: requestId,
    });
    // R§9: events:gen INCR after commit (the cache-invalidator repeats it).
    tx.afterCommit(async () => {
      await this.cache.incr('events:gen');
    });
    return event;
  }
}
