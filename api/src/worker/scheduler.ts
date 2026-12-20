import { MikroORM } from '@mikro-orm/postgresql';
import { v7 as uuidv7 } from 'uuid';
import { Clock } from '../shared/application/clock';
import { Job } from '../shared/application/job';
import { JobLeaseEntity } from '../shared/infrastructure/persistence/job-lease.entity';

export interface SchedulerSettings {
  tickMs: number;
  leaseMs: number;
  renewMs: number;
  /** Overrides every job's interval (tests). */
  intervalMs?: number;
}

export interface SchedulerLogger {
  warn(obj: object, msg: string): void;
}

/**
 * Scheduled jobs with `job_lease` rows (R§7, R§20; T038): a run takes the lease with a guarded ORM update
 * (`expires_at < now`), renews it every `renewMs` (guarded by its token) and releases it at the end. A lost renewal
 * aborts the run. Each instance keeps a running flag per job.
 */
export class Scheduler {
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;
  private readonly running = new Map<string, { promise: Promise<void>; abort: AbortController }>();
  private readonly lastStart = new Map<string, number>();

  constructor(
    private readonly orm: MikroORM,
    private readonly jobs: Job[],
    private readonly instance: string,
    private readonly settings: SchedulerSettings,
    private readonly clock: Clock,
    private readonly logger: SchedulerLogger = { warn: () => undefined },
  ) {}

  async start(): Promise<void> {
    const em = this.orm.em.fork();
    for (const job of this.jobs) {
      await em.createQueryBuilder(JobLeaseEntity).insert({ job: job.name }).onConflict('job').ignore().execute('run');
    }
    // stop() may run while the inserts above await; a timer set after it would never be cleared.
    if (this.stopped) return;
    this.timer = setInterval(() => this.tick(), this.settings.tickMs);
    this.tick();
  }

  private tick(): void {
    if (this.stopped) return;
    const now = this.clock.now().getTime();
    for (const job of this.jobs) {
      if (this.running.has(job.name)) continue;
      const interval = this.settings.intervalMs ?? job.intervalMs;
      const last = this.lastStart.get(job.name);
      if (last !== undefined && now - last < interval) continue;
      const abort = new AbortController();
      const promise = this.runJob(job, abort)
        .catch((e) => this.logger.warn({ err: e, job: job.name }, 'job failed'))
        .finally(() => this.running.delete(job.name));
      this.running.set(job.name, { promise, abort });
    }
  }

  private until(): Date {
    return new Date(this.clock.now().getTime() + this.settings.leaseMs);
  }

  private async runJob(job: Job, abort: AbortController): Promise<void> {
    const token = uuidv7();
    const em = this.orm.em.fork();
    const taken = await em.nativeUpdate(
      JobLeaseEntity,
      { job: job.name, expiresAt: { $lt: this.clock.now() } },
      { owner: this.instance, leaseToken: token, expiresAt: this.until() },
    );
    if (taken === 0) return; // another instance holds it: skip this tick
    this.lastStart.set(job.name, this.clock.now().getTime());
    const renew = setInterval(() => {
      em.fork()
        .nativeUpdate(JobLeaseEntity, { job: job.name, leaseToken: token }, { expiresAt: this.until() })
        .then((n) => {
          if (n === 0) abort.abort();
        })
        .catch(() => abort.abort());
    }, this.settings.renewMs);
    try {
      await job.run(abort.signal);
    } finally {
      clearInterval(renew);
      await em
        .fork()
        .nativeUpdate(JobLeaseEntity, { job: job.name, leaseToken: token }, { expiresAt: this.clock.now() })
        .catch(() => undefined);
    }
  }

  /** Stops ticking, aborts running jobs and waits for them (their leases are released). */
  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    for (const r of this.running.values()) r.abort.abort();
    await Promise.all([...this.running.values()].map((r) => r.promise));
  }
}
