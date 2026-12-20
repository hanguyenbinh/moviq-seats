/** Cached public summary of one event (R§9 key `event:{id}`). */
export interface EventSummary {
  id: string;
  title: string;
  startsAt: string;
  capacity: number;
  confirmedCount: number;
  waitlistCount: number;
  status: 'SCHEDULED' | 'CANCELLED';
  organizerName: string;
  version: number;
}

export interface PublicEvent {
  id: string;
  title: string;
  startsAt: string;
  capacity: number;
  seatsLeft: number;
  confirmedCount: number;
  waitlistCount: number;
  status: 'SCHEDULED' | 'CANCELLED';
  started: boolean;
  organizerName: string;
  version: number;
}

/** "Started" = now ≥ starts_at (data-model.md event; derived, so it changes without a write). */
export const isStarted = (startsAt: string, now: Date): boolean => now.getTime() >= new Date(startsAt).getTime();

/** Public body of GET /events/:id: the same for every caller, no email (FR-007). */
export function presentEvent(s: EventSummary, now: Date): PublicEvent {
  return {
    id: s.id,
    title: s.title,
    startsAt: s.startsAt,
    capacity: s.capacity,
    seatsLeft: Math.max(0, s.capacity - s.confirmedCount),
    confirmedCount: s.confirmedCount,
    waitlistCount: s.waitlistCount,
    status: s.status,
    started: isStarted(s.startsAt, now),
    organizerName: s.organizerName,
    version: s.version,
  };
}

/** `ETag: "<v>-<open|started>"` (contracts/api.md): a new version or the start passing changes it. */
export function etagOf(version: number, started: boolean): string {
  return `"${version}-${started ? 'started' : 'open'}"`;
}
