import { subscribersOf, subscriptionTable } from './subscriptions';

const msg = (type: string, data: Record<string, unknown> = {}) => ({ type, data }) as Parameters<typeof subscribersOf>[0];

/** Coverage review 2026-12-19: subscription table of R§7. */
describe('subscribersOf', () => {
  it.each(['EventCreated', 'EventUpdated', 'EventCancelled', 'UserUpdated'])('happy: %s → cache-invalidator only', (type) => {
    expect(subscribersOf(msg(type))).toEqual(['cache-invalidator']);
  });

  it.each(['RegistrationConfirmed', 'RegistrationWaitlisted', 'RegistrationPromoted'])('happy: %s → notifications + cache-invalidator', (type) => {
    expect(subscribersOf(msg(type))).toEqual(['notifications', 'cache-invalidator']);
  });

  it.each(['ADMIN', 'EVENT_CANCELLED'])('happy: RegistrationCancelled by %s → the user is told', (reason) => {
    expect(subscribersOf(msg('RegistrationCancelled', { reason }))).toEqual(['notifications', 'cache-invalidator']);
  });

  it.each(['SELF', 'USER_DELETED', undefined])('edge: RegistrationCancelled by %s → no notification', (reason) => {
    expect(subscribersOf(msg('RegistrationCancelled', { reason }))).toEqual(['cache-invalidator']);
  });

  it('happy: UserDeleted → cache-invalidator + user-deletion', () => {
    expect(subscribersOf(msg('UserDeleted'))).toEqual(['cache-invalidator', 'user-deletion']);
  });

  it('negative: an unknown type has no subscriber', () => {
    expect(subscribersOf(msg('ProbeHappened'))).toEqual([]);
  });
});

describe('subscriptionTable', () => {
  it('happy: extra subscriptions are added once, without duplicates', () => {
    const table = subscriptionTable({ EventCreated: ['probe', 'cache-invalidator'] });
    expect(table(msg('EventCreated'))).toEqual(['cache-invalidator', 'probe']);
    expect(table(msg('UserDeleted'))).toEqual(['cache-invalidator', 'user-deletion']);
  });

  it('edge: no extra table → the static table', () => {
    expect(subscriptionTable()(msg('EventCancelled'))).toEqual(['cache-invalidator']);
  });
});
