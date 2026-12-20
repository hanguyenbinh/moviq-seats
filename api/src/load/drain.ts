import 'reflect-metadata';
import { EntityManager } from '@mikro-orm/postgresql';
import { OutboxEventEntity } from '../shared/infrastructure/persistence/outbox-event.entity';
import { runCheck } from './reads';

const TIMEOUT_MS = Number(process.env.DRAIN_TIMEOUT_MS ?? 120_000);
const POLL_MS = 1000;

/** Outbox events whose deliveries are not all done (`pending_deliveries > 0`). */
export async function pendingEvents(em: EntityManager): Promise<number> {
  return em.fork().count(OutboxEventEntity, { pendingDeliveries: { $gt: 0 } });
}

/** R§18 "drain": waits until `pending_deliveries = 0` everywhere (or the timeout) and reports what is left. */
export async function waitDrained(em: EntityManager, timeoutMs: number = TIMEOUT_MS, pollMs: number = POLL_MS): Promise<string[]> {
  const start = Date.now();
  let left = await pendingEvents(em);
  while (left > 0 && Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, pollMs));
    left = await pendingEvents(em);
  }
  console.log(`drain: ${Math.round((Date.now() - start) / 100) / 10} s`);
  return left > 0 ? [`not-drained: ${left} outbox events still pending after ${timeoutMs} ms`] : [];
}

if (require.main === module) runCheck('drain', (em) => waitDrained(em));
