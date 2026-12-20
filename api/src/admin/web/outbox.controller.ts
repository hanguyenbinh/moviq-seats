import { Controller, Get, Headers, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CommandRunnerPort } from '../../shared/application/command-runner';
import { TOKENS } from '../../shared/tokens';
import { UserThrottle } from '../../shared/web/decorators';
import { encodeCursor } from '../../shared/web/list-params';
import { SeatsRequestFields } from '../../shared/web/request';
import { AdminOnly } from '../../shared/web/roles';
import { DeliveryItem, ListDeliveriesQuery } from '../application/queries/list-deliveries.query';
import { RetryDeliveryUseCase } from '../application/retry-delivery.use-case';
import { parseDeliveryList } from './ops-list-params';
import type { RawQuery } from './user-list-params';

/** `/admin/outbox` (contracts/api.md §Admin): deliveries list (cursor, no total) and the retry of a dead delivery. */
@Controller('admin/outbox')
@AdminOnly()
export class OutboxController {
  constructor(
    @Inject(TOKENS.commandRunner) private readonly runner: CommandRunnerPort,
    private readonly deliveries: ListDeliveriesQuery,
    private readonly retryDelivery: RetryDeliveryUseCase,
  ) {}

  @Get()
  async list(@Query() query: RawQuery): Promise<{ items: DeliveryItem[]; nextCursor: string | null }> {
    const page = await this.deliveries.execute(parseDeliveryList(query));
    return { items: page.items, nextCursor: page.next === null ? null : encodeCursor(page.next) };
  }

  @Post(':outboxId/:consumer/retry')
  @UserThrottle('adminWrite')
  async retry(
    @Param('outboxId') outboxId: string,
    @Param('consumer') consumer: string,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: Request & SeatsRequestFields,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    const actor = { id: req.user!.id, tokenVersion: req.user!.tokenVersion };
    const result = await this.runner.run<{ outboxId: string; consumer: string }>(
      {
        userId: actor.id,
        key,
        method: 'POST',
        route: '/admin/outbox/:outboxId/:consumer/retry',
        hashInput: { outboxId, consumer },
        requestId: req.requestId,
      },
      async (tx) => ({ status: 200, stored: await this.retryDelivery.execute(tx, { outboxId, consumer, actor, requestId: req.requestId }) }),
      async (stored) => stored,
    );
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    res.status(result.status);
    return result.body;
  }
}
