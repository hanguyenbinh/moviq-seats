import { IdGenerator } from '../../shared/application/id-generator';
import { Consumer, DeliveredEvent } from '../../shared/application/outbox';
import { UnitOfWork } from '../../shared/application/unit-of-work';
import { NotificationFacts, NotificationKind, NotificationRepository } from './notification.repository';

const KEYS: Record<NotificationKind, string> = {
  CONFIRMED: 'notifications.confirmed',
  WAITLISTED: 'notifications.waitlisted',
  PROMOTED: 'notifications.promoted',
  REMOVED_BY_ADMIN: 'notifications.removedByAdmin',
  EVENT_CANCELLED: 'notifications.eventCancelled',
};

/** Event type (and cancel reason) → kind (FR-020, R§7). Self cancel and user-deletion cancel give none. */
function kindOf(event: DeliveredEvent): NotificationKind | null {
  switch (event.type) {
    case 'RegistrationConfirmed':
      return 'CONFIRMED';
    case 'RegistrationWaitlisted':
      return 'WAITLISTED';
    case 'RegistrationPromoted':
      return 'PROMOTED';
    case 'RegistrationCancelled':
      if (event.payload.data.reason === 'ADMIN') return 'REMOVED_BY_ADMIN';
      return event.payload.data.reason === 'EVENT_CANCELLED' ? 'EVENT_CANCELLED' : null;
    default:
      return null;
  }
}

function idOf(data: Record<string, unknown>, field: 'userId' | 'eventId'): string {
  const v = data[field];
  if (typeof v !== 'string' || v === '') throw new Error(`notifications: payload has no ${field}`);
  return v;
}

/**
 * `notifications` (R§7, R§8, FR-020): one row per outbox event (`message_key` + params: event title, start, position),
 * written with the inbox row in one tx, so a repeat delivery adds nothing. Payloads hold ids only, so title, start and
 * position are read now. Dead after 8 failed attempts.
 */
export class NotifyConsumer implements Consumer {
  readonly name = 'notifications';
  readonly deadRule = 'attempts' as const;

  constructor(
    private readonly uow: UnitOfWork,
    private readonly repo: NotificationRepository,
    private readonly facts: NotificationFacts,
    private readonly ids: IdGenerator,
  ) {}

  async handle(event: DeliveredEvent): Promise<'done'> {
    const kind = kindOf(event);
    if (!kind) return 'done';
    const userId = idOf(event.payload.data, 'userId');
    const eventId = idOf(event.payload.data, 'eventId');
    const scope = this.uow.read();
    const info = await this.facts.event(scope, eventId);
    if (!info) throw new Error(`notifications: event ${eventId} not found`);
    const params: Record<string, unknown> = { eventTitle: info.title, startsAt: info.startsAt.toISOString() };
    if (kind === 'WAITLISTED') {
      const position = await this.facts.waitlistPosition(scope, event.aggregateId);
      if (position === null) throw new Error(`notifications: no waitlist position for registration ${event.aggregateId}`);
      params.position = position;
    }
    await this.uow.write((tx) =>
      this.repo.insertOnce(tx, event.outboxId, {
        id: this.ids.next(),
        userId,
        eventId,
        kind,
        messageKey: KEYS[kind],
        params,
        occurredAt: event.occurredAt,
      }),
    );
    return 'done';
  }
}
