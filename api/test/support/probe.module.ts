import { Body, Controller, Get, Headers, HttpCode, Inject, Module, Param, Post, Req, Res } from '@nestjs/common';
import { IsArray, IsOptional, IsString, IsUUID } from 'class-validator';
import type { Request, Response } from 'express';
import { v7 as uuidv7 } from 'uuid';
import { BulkCommandRunnerPort, CommandRunnerPort } from '../../src/shared/application/command-runner';
import { Job } from '../../src/shared/application/job';
import { Consumer, DeliveredEvent, OutboxWriter } from '../../src/shared/application/outbox';
import { Tx } from '../../src/shared/application/unit-of-work';
import { DomainError } from '../../src/shared/domain/domain-error';
import { ErrorCode } from '../../src/shared/domain/error-code';
import { emOf } from '../../src/shared/infrastructure/db/em-of';
import { processOnce } from '../../src/shared/infrastructure/outbox/inbox';
import { TOKENS } from '../../src/shared/tokens';
import { Public, UserThrottle } from '../../src/shared/web/decorators';
import { SeatsRequestFields } from '../../src/shared/web/request';
import { UuidParamPipe } from '../../src/shared/web/validation.pipe';
import { TestProbeEntity } from './probe/test-probe.entity';

/** Switches and records the probe exposes to specs (T011). */
export class ProbeControl {
  /** Consumer `probe`: fail the next N deliveries. */
  failNext = 0;
  /** Consumer `probe`: answer 'continue' for the next N deliveries. */
  continueNext = 0;
  handled: Array<{ instance?: string; event: DeliveredEvent }> = [];
  logLines: string[] = [];
  /** Job `probe-job`. */
  jobDurationMs = 0;
  jobRuns: Array<{ instance: string; start: number; end?: number; aborted?: boolean }> = [];
  /** Route: throw this code inside the effect tx (after the insert) when set. */
  effectError?: ErrorCode | 'TRANSIENT';
  /** Bulk route: this item id fails transiently once. */
  failItemOnce?: string;
}

export class ProbeBody {
  @IsOptional()
  @IsString()
  value?: string;
}

export class ProbeBulkBody {
  @IsArray()
  @IsUUID('all', { each: true })
  ids!: string[];
}

@Controller('test/probe')
export class ProbeController {
  constructor(
    @Inject(TOKENS.commandRunner) private readonly runner: CommandRunnerPort,
    @Inject(TOKENS.outbox) private readonly outbox: OutboxWriter,
    private readonly control: ProbeControl,
  ) {}

  @Get('public')
  @Public()
  publicRoute(): { ok: true } {
    return { ok: true };
  }

  @Post('bulk')
  @UserThrottle('adminWrite')
  async bulk(
    @Body() body: ProbeBulkBody,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: Request & SeatsRequestFields,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    const result = await (this.runner as unknown as BulkCommandRunnerPort).runBulk(
      {
        userId: req.user!.id,
        key,
        method: 'POST',
        route: '/test/probe/bulk',
        hashInput: { body },
        requestId: req.requestId,
        action: 'probe',
        ids: body.ids,
      },
      async (itemId, tx) => {
        if (this.control.failItemOnce === itemId) {
          this.control.failItemOnce = undefined;
          throw Object.assign(new Error('lock timeout'), { code: '55P03' });
        }
        return this.effect(tx, itemId, `bulk:${itemId}`, null, req.requestId);
      },
    );
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    res.status(result.status);
    return result.body;
  }

  @Post(':id')
  @UserThrottle('seats')
  async probe(
    @Param('id', new UuidParamPipe('id')) id: string,
    @Body() body: ProbeBody,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: Request & SeatsRequestFields,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    const result = await this.runner.run<{ rowId: string; value: string | null }>(
      {
        userId: req.user!.id,
        key,
        method: 'POST',
        route: '/test/probe/:id',
        hashInput: { id, query: req.query, body, ifMatch: req.headers['if-match'] ?? null },
        admissionEventId: id,
        requestId: req.requestId,
      },
      async (tx) => this.effect(tx, id, key ?? '', body.value ?? null, req.requestId),
      async (stored) => stored,
    );
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    res.status(result.status);
    return result.body;
  }

  private async effect(tx: Tx, probeId: string, key: string, value: string | null, requestId: string) {
    const em = emOf(tx);
    const row = em.create(TestProbeEntity, { id: uuidv7(), probeId, idemKey: key, value });
    await em.flush();
    await this.outbox.append(tx, {
      type: 'ProbeHappened',
      aggregateType: 'probe',
      aggregateId: probeId,
      data: { rowId: row.id },
      aggregateVersion: 1,
      correlationId: requestId,
    });
    const err = this.control.effectError;
    if (err) {
      this.control.effectError = undefined;
      if (err === 'TRANSIENT') throw Object.assign(new Error('lock timeout'), { code: '55P03' });
      throw new DomainError(err);
    }
    return { status: 201, stored: { rowId: row.id, value } };
  }
}

/** Public route under /auth/*: the guard ignores Authorization here (R§3 step 3). */
@Controller('auth')
export class ProbeAuthController {
  @Post('probe-echo')
  @HttpCode(200)
  @Public()
  echo(): { ok: true } {
    return { ok: true };
  }
}

/** Consumer `probe` (subscribed to ProbeHappened in tests only). */
export class ProbeConsumer implements Consumer {
  readonly name = 'probe';
  readonly deadRule = 'attempts' as const;
  constructor(private readonly control: ProbeControl) {}
  async handle(event: DeliveredEvent): Promise<'done' | 'continue'> {
    this.control.logLines.push(`consumer=probe outboxId=${event.outboxId} correlationId=${event.payload.meta.correlationId}`);
    if (this.control.failNext > 0) {
      this.control.failNext -= 1;
      throw new Error('probe failure');
    }
    this.control.handled.push({ event });
    if (this.control.continueNext > 0) {
      this.control.continueNext -= 1;
      return 'continue';
    }
    return 'done';
  }
}

/** Consumer `probe-long` with the 24 h dead rule (long-lived consumers, R§7). */
export class ProbeLongConsumer implements Consumer {
  readonly name = 'probe-long';
  readonly deadRule = 'duration' as const;
  failing = false;
  async handle(): Promise<'done'> {
    if (this.failing) throw new Error('probe-long failure');
    return 'done';
  }
}

/** Inbox-backed effect used by the inbox spec: one test_probe row per outbox id. */
export async function probeInboxEffect(tx: Tx, outboxId: string): Promise<boolean> {
  return processOnce(tx, 'probe-inbox', outboxId, async () => {
    const em = emOf(tx);
    em.create(TestProbeEntity, { id: uuidv7(), probeId: uuidv7(), idemKey: `inbox:${outboxId}`, value: outboxId });
    await em.flush();
  });
}

/** Job `probe-job`: records each run; runs for `jobDurationMs`, stopping early when aborted. */
export class ProbeJob implements Job {
  readonly name = 'probe-job';
  readonly intervalMs = 200;
  constructor(
    private readonly control: ProbeControl,
    private readonly instance: () => string,
  ) {}
  async run(signal: AbortSignal): Promise<void> {
    const run: ProbeControl['jobRuns'][number] = { instance: this.instance(), start: Date.now() };
    this.control.jobRuns.push(run);
    const until = Date.now() + this.control.jobDurationMs;
    while (Date.now() < until && !signal.aborted) await new Promise((r) => setTimeout(r, 20));
    run.aborted = signal.aborted;
    run.end = Date.now();
  }
}

export const PROBE_SUBSCRIPTIONS = { ProbeHappened: ['probe', 'probe-long'] };

@Module({
  controllers: [ProbeController, ProbeAuthController],
  providers: [
    ProbeControl,
    { provide: ProbeConsumer, useFactory: (c: ProbeControl) => new ProbeConsumer(c), inject: [ProbeControl] },
    ProbeLongConsumer,
  ],
  exports: [ProbeControl, ProbeConsumer, ProbeLongConsumer],
})
export class ProbeModule {}
