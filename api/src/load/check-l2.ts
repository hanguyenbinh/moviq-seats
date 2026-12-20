import 'reflect-metadata';
import { EntityManager } from '@mikro-orm/postgresql';
import { PromotionEntity } from '../events/infrastructure/persistence/promotion.entity';
import { eventTitle, L2 } from './plan';
import { EventCounters, readEvent, Row, runCheck } from './reads';

export interface L2Params {
  capacity: number;
  oldWaitlist: number;
  cancels: number;
  newcomers: number;
}
export const L2_PARAMS: L2Params = { capacity: L2.capacity, oldWaitlist: L2.waitlisted, cancels: L2.cancels, newcomers: L2.newcomers };

/** A promotion row of the event (`reason` as in PromotionEntity). */
export interface PromotionRow {
  registrationId: string;
  reason: string;
}

/**
 * R§18 L2: start = the L1 end state (`capacity` CONFIRMED in group `confirmed`, `oldWaitlist` WAITLISTED in group
 * `waitlisted`); `cancels` confirmed users cancel (the first `cancels` by index) while `newcomers` new users sign up.
 * End: confirmed = capacity; `cancels` promotions, each the earliest of the old waitlist; every newcomer is WAITLISTED
 * behind the whole old waitlist (higher `seq` than every old waiting user); counters = row counts.
 */
export function evaluateL2(event: EventCounters, rows: Row[], promotions: PromotionRow[], p: L2Params = L2_PARAMS): string[] {
  const out: string[] = [];
  const active = rows.filter((r) => r.status !== 'CANCELLED');
  const confirmed = active.filter((r) => r.status === 'CONFIRMED');
  const waiting = active.filter((r) => r.status === 'WAITLISTED');
  if (confirmed.length !== p.capacity) out.push(`confirmed: ${confirmed.length}/${p.capacity}`);
  if (event.confirmedCount !== confirmed.length || event.waitlistCount !== waiting.length) {
    out.push(`counters: ${event.id} confirmed ${event.confirmedCount}/${confirmed.length} waitlist ${event.waitlistCount}/${waiting.length}`);
  }
  const perUser = new Map<string, number>();
  for (const r of active) perUser.set(r.userId, (perUser.get(r.userId) ?? 0) + 1);
  for (const [userId, n] of perUser) if (n > 1) out.push(`duplicate-active: ${userId} ${n}`);

  const cancelled = rows.filter((r) => r.status === 'CANCELLED');
  const badCancel = cancelled.filter((r) => r.group !== 'confirmed' || r.index >= p.cancels);
  if (cancelled.length !== p.cancels || badCancel.length) out.push(`cancelled: ${cancelled.length}/${p.cancels} (${badCancel.length} outside the first ${p.cancels} confirmed)`);

  const old = active.filter((r) => r.group === 'waitlisted');
  const promoted = old.filter((r) => r.status === 'CONFIRMED').sort((a, b) => a.seq - b.seq);
  const stillWaiting = old.filter((r) => r.status === 'WAITLISTED').sort((a, b) => a.seq - b.seq);
  if (promoted.length !== p.cancels) out.push(`promoted-from-old-waitlist: ${promoted.length}/${p.cancels}`);
  if (promoted.length && stillWaiting.length && promoted[promoted.length - 1].seq > stillWaiting[0].seq) {
    out.push(`promotion-order: promoted seq ${promoted[promoted.length - 1].seq} above waiting seq ${stillWaiting[0].seq}`);
  }
  const rowIds = new Set(promoted.map((r) => r.id));
  const reasons = promotions.filter((x) => x.reason === 'CANCEL');
  if (promotions.length !== p.cancels || reasons.length !== p.cancels) out.push(`promotions: ${promotions.length} rows, ${reasons.length} CANCEL / ${p.cancels}`);
  for (const x of promotions) if (!rowIds.has(x.registrationId)) out.push(`promotion-target: ${x.registrationId} is not a promoted old waiter`);

  const newcomers = active.filter((r) => r.group === 'newcomers');
  if (newcomers.length !== p.newcomers) out.push(`newcomers-with-a-row: ${newcomers.length}/${p.newcomers}`);
  const lastOld = Math.max(...old.map((r) => r.seq), -Infinity);
  for (const r of newcomers) {
    if (r.status !== 'WAITLISTED') out.push(`newcomer-not-waitlisted: ${r.userId} ${r.status}`);
    else if (r.seq < lastOld) out.push(`newcomer-ahead: ${r.userId} seq ${r.seq} below old waiter seq ${lastOld}`);
  }
  if (waiting.length !== p.oldWaitlist - p.cancels + p.newcomers) out.push(`waitlist: ${waiting.length}/${p.oldWaitlist - p.cancels + p.newcomers}`);
  return out;
}

export async function checkL2(em: EntityManager): Promise<string[]> {
  const { event, rows } = await readEvent(em, eventTitle('hot'));
  const promotions = await em.fork().find(PromotionEntity, { eventId: event.id });
  return evaluateL2(event, rows, promotions.map((x) => ({ registrationId: x.registrationId, reason: x.reason })));
}

if (require.main === module) runCheck('check-l2', checkL2);
