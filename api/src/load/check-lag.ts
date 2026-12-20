import 'reflect-metadata';
import { EntityManager } from '@mikro-orm/postgresql';
import { NotificationEntity } from '../notifications/infrastructure/persistence/notification.entity';
import { OutboxDeliveryEntity } from '../shared/infrastructure/persistence/outbox-delivery.entity';
import { runCheck } from './reads';

export const LAG_P95_LIMIT_MS = 5000;

/** Nearest-rank percentile (p in 0..100) of a non-empty list. */
export function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

/**
 * R§18 L7: p95(notification `created_at` − `occurred_at`) < 5 s and 0 dead deliveries. An empty sample is a violation:
 * it proves nothing.
 */
export function evaluateLag(lagsMs: number[], dead: number, limitMs: number = LAG_P95_LIMIT_MS): string[] {
  const out: string[] = [];
  if (lagsMs.length === 0) out.push('lag: no notifications to measure');
  else {
    const p95 = percentile(lagsMs, 95);
    if (p95 >= limitMs) out.push(`lag-p95: ${p95} ms >= ${limitMs} ms`);
  }
  if (dead > 0) out.push(`dead-deliveries: ${dead}`);
  return out;
}

export async function checkLag(root: EntityManager): Promise<string[]> {
  const em = root.fork();
  const notes = await em.find(NotificationEntity, {}, { fields: ['occurredAt', 'createdAt'] });
  const dead = await em.count(OutboxDeliveryEntity, { deadAt: { $ne: null } });
  const lags = notes.map((n) => n.createdAt.getTime() - n.occurredAt.getTime());
  if (lags.length) console.log(`lag: ${lags.length} notifications, p50 ${percentile(lags, 50)} ms, p95 ${percentile(lags, 95)} ms, max ${Math.max(...lags)} ms`);
  return evaluateLag(lags, dead);
}

if (require.main === module) runCheck('check-lag', checkLag);
