import { LockMode } from '@mikro-orm/core';
import { MikroORM } from '@mikro-orm/postgresql';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../../application/clock';
import { Hooks } from '../../application/hooks';
import { Consumer, DeliveredEvent, OutboxType } from '../../application/outbox';
import { OutboxDeliveryEntity } from '../persistence/outbox-delivery.entity';
import { OutboxEventEntity } from '../persistence/outbox-event.entity';
import { scrubError } from './scrub';

export interface RelayOptions {
  instance: string;
  pollMs: number;
  leaseMs: number;
  /** Batch per consumer (R§7: 100, 20 for user-deletion). */
  batch?: (consumer: string) => number;
  dispatchLimitMs?: number;
}

export interface RelayLogger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
}

const MAX_ATTEMPTS = 8;
const DEAD_AFTER_MS = 24 * 3600 * 1000;
const MAX_BACKOFF_MS = 5 * 60 * 1000;
const DISPATCH_LIMIT_MS = 30000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class DispatchTimeout extends Error {
  constructor() {
    super('dispatch took longer than its limit');
    this.name = 'DispatchTimeout';
  }
}

/** One relay loop per consumer (R§7; T032). Leases with SKIP LOCKED, dispatches outside a tx, guarded ack/fail. */
export class Relay {
  private stopped = false;
  private loops: Promise<void>[] = [];

  constructor(
    private readonly orm: MikroORM,
    private readonly consumers: Consumer[],
    private readonly hooks: Hooks,
    private readonly clock: Clock,
    private readonly opts: RelayOptions,
    private readonly logger: RelayLogger = { info: () => undefined, warn: () => undefined },
  ) {}

  start(): void {
    this.loops = this.consumers.map((c) => this.loop(c));
  }

  /** Stops claiming; in-flight dispatches finish; unprocessed leases are released. */
  async stop(): Promise<void> {
    this.stopped = true;
    await Promise.all(this.loops);
  }

  private batchOf(consumer: string): number {
    return this.opts.batch?.(consumer) ?? (consumer === 'user-deletion' ? 20 : 100);
  }

  private async loop(consumer: Consumer): Promise<void> {
    while (!this.stopped) {
      let full = false;
      try {
        full = await this.tick(consumer);
      } catch (e) {
        this.logger.warn({ err: e, consumer: consumer.name, instance: this.opts.instance }, 'relay tick failed');
      }
      if (!full && !this.stopped) await sleep(this.opts.pollMs);
    }
  }

  /** Leases one batch and dispatches it; true when the batch was full. */
  async tick(consumer: Consumer): Promise<boolean> {
    const batch = this.batchOf(consumer.name);
    const leased = await this.orm.em.fork().transactional(async (em) => {
      const now = this.clock.now();
      const rows = await em.find(
        OutboxDeliveryEntity,
        { consumer: consumer.name, deliveredAt: null, deadAt: null, availableAt: { $lte: now } },
        {
          orderBy: { availableAt: 'asc', outboxId: 'asc' },
          limit: batch,
          lockMode: LockMode.PESSIMISTIC_PARTIAL_WRITE,
        },
      );
      const until = new Date(now.getTime() + this.opts.leaseMs);
      return rows.map((r) => {
        r.availableAt = until;
        r.leaseToken = uuidv7();
        return { outboxId: r.outboxId, token: r.leaseToken };
      });
    });
    let i = 0;
    try {
      for (; i < leased.length; i++) {
        if (this.stopped) {
          await this.release(consumer.name, leased.slice(i));
          break;
        }
        await this.dispatchOne(consumer, leased[i].outboxId, leased[i].token);
      }
    } catch (e) {
      // An error in the batch (DB blip in renew / ack / fail) would leave rows i.. leased for `leaseMs`: hand them back now.
      await this.release(consumer.name, leased.slice(i)).catch((re) =>
        this.logger.warn({ err: re, consumer: consumer.name, instance: this.opts.instance }, 'relay release after a failed tick failed'),
      );
      throw e;
    }
    return leased.length === batch;
  }

  private guard(consumer: string, outboxId: string, token: string) {
    return { outboxId, consumer, leaseToken: token, deliveredAt: null, deadAt: null };
  }

  private async release(consumer: string, rows: Array<{ outboxId: string; token: string }>): Promise<void> {
    const em = this.orm.em.fork();
    for (const r of rows) {
      await em.nativeUpdate(OutboxDeliveryEntity, this.guard(consumer, r.outboxId, r.token), {
        availableAt: this.clock.now(),
        leaseToken: null,
      });
    }
  }

  private async dispatchOne(consumer: Consumer, outboxId: string, token: string): Promise<void> {
    await this.hooks.point('beforeDispatch', this.opts.instance);
    const em = this.orm.em.fork();
    // Renew right before the dispatch; 0 rows → another relay owns it or it is done (R§7).
    const renewed = await em.nativeUpdate(OutboxDeliveryEntity, this.guard(consumer.name, outboxId, token), {
      availableAt: new Date(this.clock.now().getTime() + this.opts.leaseMs),
    });
    if (renewed === 0) return;
    const ev = await em.findOne(OutboxEventEntity, outboxId);
    if (!ev) return;
    const event: DeliveredEvent = {
      outboxId: ev.id,
      type: ev.type as OutboxType,
      aggregateType: ev.aggregateType,
      aggregateId: ev.aggregateId,
      payload: ev.payload,
      occurredAt: ev.occurredAt,
    };
    let answer: 'done' | 'continue';
    try {
      answer = await this.withLimit(consumer.handle(event));
    } catch (e) {
      await this.fail(consumer, outboxId, token, e);
      return;
    }
    if (answer === 'continue') {
      await em.nativeUpdate(OutboxDeliveryEntity, this.guard(consumer.name, outboxId, token), {
        availableAt: this.clock.now(),
        leaseToken: null,
      });
      return;
    }
    await this.ack(consumer.name, outboxId, token);
  }

  private async withLimit<T>(p: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new DispatchTimeout()), this.opts.dispatchLimitMs ?? DISPATCH_LIMIT_MS);
    });
    try {
      return await Promise.race([p, limit]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Ack (one tx): guarded delivery update, then the event's pending counter under its row lock (CT-17, CT-26). */
  private async ack(consumer: string, outboxId: string, token: string): Promise<void> {
    await this.orm.em.fork().transactional(async (em) => {
      const now = this.clock.now();
      const n = await em.nativeUpdate(OutboxDeliveryEntity, this.guard(consumer, outboxId, token), { deliveredAt: now });
      if (n === 0) return;
      await this.decrement(em, outboxId, now);
    });
  }

  private async decrement(em: MikroORM['em'], outboxId: string, now: Date): Promise<void> {
    const ev = await em.findOneOrFail(OutboxEventEntity, outboxId, { lockMode: LockMode.PESSIMISTIC_WRITE });
    ev.pendingDeliveries -= 1;
    ev.doneAt = ev.pendingDeliveries === 0 ? now : null;
  }

  /** Failure: attempts + 1, backoff min(2^n s, 5 min), dead by the consumer's rule; guarded like the ack. */
  private async fail(consumer: Consumer, outboxId: string, token: string, err: unknown): Promise<void> {
    await this.orm.em.fork().transactional(async (em) => {
      const d = await em.findOne(OutboxDeliveryEntity, this.guard(consumer.name, outboxId, token), {
        lockMode: LockMode.PESSIMISTIC_WRITE,
      });
      if (!d) return;
      const now = this.clock.now();
      d.attempts += 1;
      d.firstFailedAt ??= now;
      d.lastError = scrubError(err);
      const dead =
        consumer.deadRule === 'attempts'
          ? d.attempts >= MAX_ATTEMPTS
          : now.getTime() - d.firstFailedAt.getTime() >= DEAD_AFTER_MS;
      if (dead) {
        d.deadAt = now;
        await this.decrement(em, outboxId, now);
        this.logger.warn({ consumer: consumer.name, outboxId, attempts: d.attempts }, 'delivery dead');
      } else {
        d.availableAt = new Date(now.getTime() + Math.min(2 ** d.attempts * 1000, MAX_BACKOFF_MS));
        d.leaseToken = null; // in backoff, not leased: the next lease writes a fresh token
      }
    });
  }
}
