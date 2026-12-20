import { MikroORM } from '@mikro-orm/postgresql';
import { Clock } from '../../application/clock';
import { Job } from '../../application/job';
import { OutboxOps } from '../../application/outbox';
import { NotificationEntity } from '../../../notifications/infrastructure/persistence/notification.entity';
import { IdempotencyKeyEntity } from '../persistence/idempotency-key.entity';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

/** Deletes expired idempotency keys that hold no live lease (R§5; hourly). */
export class IdempotencyCleanupJob implements Job {
  readonly name = 'idempotency-cleanup';
  readonly intervalMs = HOUR;
  constructor(
    private readonly orm: MikroORM,
    private readonly clock: Clock,
  ) {}
  async run(): Promise<void> {
    const now = this.clock.now();
    await this.orm.em.fork().nativeDelete(IdempotencyKeyEntity, { expiresAt: { $lt: now }, lockedUntil: { $lt: now } });
  }
}

/** Outbox retention (R§7; hourly): done > 7 d, no dead delivery. */
export class OutboxRetentionJob implements Job {
  readonly name = 'outbox-retention';
  readonly intervalMs = HOUR;
  constructor(private readonly ops: OutboxOps) {}
  async run(signal: AbortSignal): Promise<void> {
    await this.ops.runRetention(undefined, { signal });
  }
}

/** Notification retention (R§7; daily): rows older than 90 days. */
export class NotificationRetentionJob implements Job {
  readonly name = 'notification-retention';
  readonly intervalMs = DAY;
  constructor(
    private readonly orm: MikroORM,
    private readonly clock: Clock,
  ) {}
  async run(): Promise<void> {
    const cutoff = new Date(this.clock.now().getTime() - 90 * DAY);
    await this.orm.em.fork().nativeDelete(NotificationEntity, { createdAt: { $lt: cutoff } });
  }
}
