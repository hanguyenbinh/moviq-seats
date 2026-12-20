import { OutboxMessage } from './outbox';

export type ConsumerName = 'notifications' | 'cache-invalidator' | 'user-deletion' | string;

/** Static subscription table of R§7. */
export function subscribersOf(message: Pick<OutboxMessage, 'type' | 'data'>): ConsumerName[] {
  switch (message.type) {
    case 'EventCreated':
    case 'EventUpdated':
    case 'EventCancelled':
    case 'UserUpdated':
      return ['cache-invalidator'];
    case 'RegistrationConfirmed':
    case 'RegistrationWaitlisted':
    case 'RegistrationPromoted':
      return ['notifications', 'cache-invalidator'];
    case 'RegistrationCancelled': {
      const reason = message.data.reason;
      return reason === 'ADMIN' || reason === 'EVENT_CANCELLED'
        ? ['notifications', 'cache-invalidator']
        : ['cache-invalidator'];
    }
    case 'UserDeleted':
      return ['cache-invalidator', 'user-deletion'];
    default:
      return [];
  }
}

/** The static table plus extra subscriptions by type (tests: probe consumers). */
export function subscriptionTable(
  extra: Record<string, string[]> = {},
): (message: Pick<OutboxMessage, 'type' | 'data'>) => ConsumerName[] {
  return (message) => [...new Set([...subscribersOf(message), ...(extra[message.type] ?? [])])];
}
