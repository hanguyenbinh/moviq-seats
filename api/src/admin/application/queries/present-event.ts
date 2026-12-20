import { EventDetailRow, EventListRow, EventRegistrationRow, PromotionRowRead } from '../event-reads';

export type AdminEventStatus = 'upcoming' | 'past' | 'cancelled';

/** The list's `status` vocabulary (same words as the filter, R§13): cancelled, else past once `now >= starts_at`, else upcoming. */
export function statusOf(row: Pick<EventListRow, 'status' | 'startsAt'>, now: Date): AdminEventStatus {
  if (row.status === 'CANCELLED') return 'cancelled';
  return now.getTime() >= row.startsAt.getTime() ? 'past' : 'upcoming';
}

/** `{id,title,startsAt,capacity,confirmedCount,waitlistCount,status,organizerName,fillRate}` (contracts/api.md §Admin). */
export function presentAdminEvent(row: EventListRow, now: Date) {
  return {
    id: row.id,
    title: row.title,
    startsAt: row.startsAt.toISOString(),
    capacity: row.capacity,
    confirmedCount: row.confirmedCount,
    waitlistCount: row.waitlistCount,
    status: statusOf(row, now),
    organizerId: row.organizerId,
    organizerName: row.organizerName,
    fillRate: row.confirmedCount / row.capacity,
  };
}

export function presentAdminEventDetail(row: EventDetailRow, now: Date) {
  return { ...presentAdminEvent(row, now), version: row.version, detailsVersion: row.detailsVersion };
}

/** A deleted user is `name: null, deleted: true` (R§13). */
export function presentEventRegistration(row: EventRegistrationRow) {
  const deleted = row.userStatus === 'DELETED';
  return {
    id: row.id,
    userId: row.userId,
    name: deleted ? null : row.name,
    ...(deleted ? { deleted: true as const } : {}),
    email: row.email,
    status: row.status,
    ...(row.position === undefined ? {} : { position: row.position }),
    createdAt: row.createdAt.toISOString(),
  };
}

export function presentPromotion(row: PromotionRowRead) {
  const deleted = row.userStatus === 'DELETED';
  return {
    registrationId: row.registrationId,
    name: deleted ? null : row.name,
    ...(deleted ? { deleted: true as const } : {}),
    reason: row.reason,
    createdAt: row.createdAt.toISOString(),
  };
}
