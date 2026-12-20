import { Tx } from '../../application/unit-of-work';
import { emOf } from '../db/em-of';
import { InboxEntity } from '../persistence/inbox.entity';

/**
 * Inbox (R§7): inserts inbox(consumer, outbox_id) with conflict ignored, then runs `effect` in the same tx only when
 * the row was new. Returns false for a repeat delivery (T033).
 */
export async function processOnce(
  tx: Tx,
  consumer: string,
  outboxId: string,
  effect: () => Promise<void>,
): Promise<boolean> {
  const em = emOf(tx);
  const res = await em
    .createQueryBuilder(InboxEntity)
    .insert({ consumer, outboxId })
    .onConflict(['consumer', 'outboxId'])
    .ignore()
    .execute('run');
  if (res.affectedRows === 0) return false;
  await effect();
  return true;
}
