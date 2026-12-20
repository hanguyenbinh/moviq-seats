import { UnitOfWork } from '../../../shared/application/unit-of-work';
import { ConsumerCounts, OpsReads, RedisMemoryPort } from '../ops-reads';

/** Redis memory alarm threshold (R§9: alarm at 80% of `maxmemory`). */
export const REDIS_MEMORY_ALARM_PCT = 80;

export interface HealthView {
  db: 'ok' | 'down';
  redis: 'ok' | 'down';
  /** used_memory / maxmemory × 100, one decimal; 0 when no `maxmemory` is set; null when Redis is down. */
  redisMemoryPct: number | null;
  /** True from 80% of `maxmemory`. */
  redisMemoryAlarm: boolean;
  outboxPending: number | null;
  outboxDead: number | null;
  perConsumer: Record<string, ConsumerCounts>;
}

/** GET /admin/health (contracts/api.md §Admin; R§9, R§17). Never throws: a dead store shows as `down`. */
export class HealthQuery {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly reads: OpsReads,
    private readonly redis: RedisMemoryPort,
    private readonly consumers: readonly string[],
  ) {}

  async execute(): Promise<HealthView> {
    const [memory, counts] = await Promise.all([
      this.redis.memory().catch(() => null),
      this.reads.deliveryCounts(this.uow.read(), this.consumers).catch(() => null),
    ]);
    const pct = memory && memory.maxBytes > 0 ? (memory.usedBytes / memory.maxBytes) * 100 : 0;
    return {
      db: counts ? 'ok' : 'down',
      redis: memory ? 'ok' : 'down',
      redisMemoryPct: memory ? Math.round(pct * 10) / 10 : null,
      redisMemoryAlarm: pct >= REDIS_MEMORY_ALARM_PCT,
      outboxPending: counts?.pending ?? null,
      outboxDead: counts?.dead ?? null,
      perConsumer: counts?.perConsumer ?? {},
    };
  }
}
