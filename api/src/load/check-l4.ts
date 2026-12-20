import 'reflect-metadata';
import { EntityManager } from '@mikro-orm/postgresql';
import { OutboxEventEntity } from '../shared/infrastructure/persistence/outbox-event.entity';
import { eventTitle, L4 } from './plan';
import { EventCounters, readEvent, Row, runCheck } from './reads';

const SIGN_UP_TYPES = ['RegistrationConfirmed', 'RegistrationWaitlisted'];

/**
 * R§18 L4: `users` users each send the same sign-up 3 times with one Idempotency-Key. End: one row per user (3 sends
 * never made a second row), seats = capacity, counters = row counts, and one sign-up outbox event per registration (aggregate = the registration id; a replay
 * runs no effect). The "replays marked" half is asserted by the k6 script (`Idempotent-Replayed`).
 */
export function evaluateL4(event: EventCounters, rows: Row[], signUpEvents: number, users: number = L4.users, capacity: number = L4.capacity): string[] {
  const out: string[] = [];
  const perUser = new Map<string, number>();
  for (const r of rows) perUser.set(r.userId, (perUser.get(r.userId) ?? 0) + 1);
  if (perUser.size !== users) out.push(`users-with-a-row: ${perUser.size}/${users}`);
  for (const [userId, n] of perUser) if (n > 1) out.push(`duplicate-rows: ${userId} ${n}`);
  if (rows.length !== users) out.push(`rows: ${rows.length}/${users}`);
  const confirmed = rows.filter((r) => r.status === 'CONFIRMED').length;
  const waiting = rows.filter((r) => r.status === 'WAITLISTED').length;
  if (confirmed !== capacity || waiting !== users - capacity) out.push(`split: ${confirmed} confirmed, ${waiting} waitlisted / ${capacity}, ${users - capacity}`);
  if (event.confirmedCount !== confirmed || event.waitlistCount !== waiting) {
    out.push(`counters: ${event.id} confirmed ${event.confirmedCount}/${confirmed} waitlist ${event.waitlistCount}/${waiting}`);
  }
  if (signUpEvents !== users) out.push(`sign-up-outbox-events: ${signUpEvents}/${users}`);
  return out;
}

export async function checkL4(em: EntityManager): Promise<string[]> {
  const { event, rows } = await readEvent(em, eventTitle('hot'));
  const outbox = await em.fork().count(OutboxEventEntity, { aggregateId: { $in: rows.map((r) => r.id) }, type: { $in: SIGN_UP_TYPES } });
  return evaluateL4(event, rows, outbox);
}

if (require.main === module) runCheck('check-l4', checkL4);
