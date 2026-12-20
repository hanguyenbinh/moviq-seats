import { CachePort } from '../../application/cache';
import { Consumer, DeliveredEvent } from '../../application/outbox';

/**
 * Repairs the cache from the outbox (R§7, R§9; T035): repeats `raise_floor` with `meta.aggregateVersion` and bumps the
 * generations. Idempotent by itself (floors only rise). A raise that did not reach Redis
 * rejects (`raiseFloorStrict`), so the delivery is retried, not acked unrepaired. Long-lived consumer: dead after 24 h of failure.
 */
export class CacheInvalidatorConsumer implements Consumer {
  readonly name = 'cache-invalidator';
  readonly deadRule = 'duration' as const;

  constructor(private readonly cache: CachePort) {}

  async handle(event: DeliveredEvent): Promise<'done'> {
    const v = event.payload.meta.aggregateVersion;
    const data = event.payload.data;
    switch (event.type) {
      case 'EventCreated':
      case 'EventUpdated':
      case 'EventCancelled':
        await this.cache.raiseFloorStrict(`event:${event.aggregateId}`, v);
        await this.cache.incr('events:gen');
        break;
      case 'RegistrationConfirmed':
      case 'RegistrationWaitlisted':
      case 'RegistrationPromoted':
      case 'RegistrationCancelled': {
        const eventId = typeof data.eventId === 'string' ? data.eventId : event.aggregateId;
        await this.cache.raiseFloorStrict(`event:${eventId}`, v);
        break;
      }
      case 'UserUpdated':
      case 'UserDeleted':
        await this.cache.raiseFloorStrict(`user:${event.aggregateId}:auth`, v);
        await this.cache.incr('names:gen');
        break;
      default:
        break;
    }
    return 'done';
  }
}
