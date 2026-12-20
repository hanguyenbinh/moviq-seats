import 'reflect-metadata';
import { EntityManager } from '@mikro-orm/postgresql';
import { eventTitle, L1 } from './plan';
import { EventCounters, readEvent, Row, runCheck } from './reads';

/**
 * R§18 L1: `users` sign up for one event of `capacity`: exactly `capacity` CONFIRMED, the rest WAITLISTED with positions
 * 1..N (positions are the rank by `seq`, so they are 1..N when no two waiting rows share a `seq`), one row per user, the
 * seats went to the first sign-ups (every CONFIRMED `seq` below every WAITLISTED `seq`), counters = row counts.
 */
export function evaluateL1(event: EventCounters, rows: Row[], users: number = L1.users, capacity: number = L1.capacity): string[] {
  const out: string[] = [];
  const confirmed = rows.filter((r) => r.status === 'CONFIRMED');
  const waiting = rows.filter((r) => r.status === 'WAITLISTED');
  const cancelled = rows.filter((r) => r.status === 'CANCELLED');
  if (cancelled.length) out.push(`cancelled-rows: ${cancelled.length}`);
  const perUser = new Map<string, number>();
  for (const r of rows) perUser.set(r.userId, (perUser.get(r.userId) ?? 0) + 1);
  if (perUser.size !== users) out.push(`users-with-a-row: ${perUser.size}/${users}`);
  for (const [userId, n] of perUser) if (n > 1) out.push(`duplicate-rows: ${userId} ${n}`);
  if (confirmed.length !== capacity) out.push(`confirmed: ${confirmed.length}/${capacity}`);
  if (waiting.length !== users - capacity) out.push(`waitlisted: ${waiting.length}/${users - capacity}`);
  if (event.confirmedCount !== confirmed.length || event.waitlistCount !== waiting.length) {
    out.push(`counters: ${event.id} confirmed ${event.confirmedCount}/${confirmed.length} waitlist ${event.waitlistCount}/${waiting.length}`);
  }
  const seqs = waiting.map((r) => r.seq).sort((a, b) => a - b);
  if (new Set(seqs).size !== seqs.length) out.push('positions: two waiting rows share a seq');
  const lastSeat = Math.max(...confirmed.map((r) => r.seq), -Infinity);
  if (seqs.length && seqs[0] < lastSeat) out.push(`seat-jump: waiting seq ${seqs[0]} below confirmed seq ${lastSeat}`);
  return out;
}

export async function checkL1(em: EntityManager): Promise<string[]> {
  const { event, rows } = await readEvent(em, eventTitle('hot'));
  return evaluateL1(event, rows);
}

if (require.main === module) runCheck('check-l1', checkL1);
