import { MikroORM } from '@mikro-orm/postgresql';
import { INestApplicationContext } from '@nestjs/common';
import { ConsumerRegistry, JobRegistry, ORM_WRITE } from '../app.module';
import { AppConfig } from '../config';
import { Clock } from '../shared/application/clock';
import { Hooks } from '../shared/application/hooks';
import { Relay } from '../shared/infrastructure/outbox/relay';
import { TOKENS } from '../shared/tokens';
import { Scheduler } from './scheduler';

export interface RelayHandle {
  stop(): Promise<void>;
}
export interface SchedulerHandle {
  stop(): Promise<void>;
}

export interface SchedulerOptions {
  /** Tick of the loop that tries to start due jobs (default 1 s). */
  tickMs?: number;
  /** `job_lease` length and renewal period (defaults 30 s / 10 s, R§7). */
  leaseMs?: number;
  renewMs?: number;
  /** Overrides every job's interval (tests). */
  intervalMs?: number;
}

/** Starts one relay loop per consumer under an instance name (R§7; T032). */
export function startRelay(ctx: INestApplicationContext, instance: string, pollMs?: number): RelayHandle {
  const config = ctx.get<AppConfig>(TOKENS.config);
  const relay = new Relay(
    ctx.get<MikroORM>(ORM_WRITE),
    ctx.get(ConsumerRegistry).all(),
    ctx.get<Hooks>(TOKENS.hooks),
    ctx.get<Clock>(TOKENS.clock),
    { instance, pollMs: pollMs ?? config.relayPollMs, leaseMs: config.relayLeaseMs },
  );
  relay.start();
  return { stop: () => relay.stop() };
}

/** Starts the scheduler: `job_lease` rows through the ORM, running flag per job (R§7, R§20; T038). */
export async function startScheduler(
  ctx: INestApplicationContext,
  instance: string,
  opts: SchedulerOptions = {},
): Promise<SchedulerHandle> {
  const config = ctx.get<AppConfig>(TOKENS.config);
  const scheduler = new Scheduler(
    ctx.get<MikroORM>(ORM_WRITE),
    ctx.get(JobRegistry).jobsFor(() => instance),
    instance,
    {
      tickMs: opts.tickMs ?? config.schedulerTickMs,
      leaseMs: opts.leaseMs ?? 30000,
      renewMs: opts.renewMs ?? 10000,
      intervalMs: opts.intervalMs,
    },
    ctx.get<Clock>(TOKENS.clock),
  );
  await scheduler.start();
  return { stop: () => scheduler.stop() };
}
