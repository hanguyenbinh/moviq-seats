import { Body, Controller, Get, Headers, Inject, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Clock } from '../../shared/application/clock';
import { CommandRunnerPort, RunResult } from '../../shared/application/command-runner';
import { UnitOfWork } from '../../shared/application/unit-of-work';
import { TOKENS } from '../../shared/tokens';
import { UserThrottle } from '../../shared/web/decorators';
import { parseIfMatch } from '../../shared/web/if-match';
import { ExportSlot } from '../../shared/web/rate-limit/export-slot';
import { SeatsRequestFields } from '../../shared/web/request';
import { AdminOnly } from '../../shared/web/roles';
import { UuidParamPipe } from '../../shared/web/validation.pipe';
import { AdminCreateEventUseCase } from '../application/events/admin-create-event.use-case';
import { BulkCancelEventsUseCase } from '../application/events/bulk-cancel-events.use-case';
import { CancelEventUseCase } from '../application/events/cancel-event.use-case';
import { eventsCsvSpec } from '../application/events/export-events';
import { UpdateEventUseCase } from '../application/events/update-event.use-case';
import { BulkRunner } from '../application/bulk-runner';
import { CsvExportPort } from '../application/csv';
import { ADMIN_EVENT_READS, AdminEventReads, EVENT_SORT_FIELDS } from '../application/event-reads';
import { AdminGetEventQuery } from '../application/queries/get-event.query';
import { AdminListEventsQuery } from '../application/queries/list-events.query';
import { ListPromotionsQuery } from '../application/queries/list-promotions.query';
import { AdminActor } from '../application/users/user-batch';
import { parseSort } from '../../shared/web/list-params';
import { parseEventFilters, parseEventList, parseLang, parsePromotionParams } from './event-list-params';
import { AdminCreateEventDto, BulkCancelEventsDto, UpdateEventDto } from './events.dto';
import { CSV_EXPORT } from './users.controller';
import { text } from './user-list-params';
import type { RawQuery } from './user-list-params';

type AdminRequest = Request & SeatsRequestFields;

const actorOf = (req: AdminRequest): AdminActor => ({ id: req.user!.id, tokenVersion: req.user!.tokenVersion });

/**
 * `/admin/events` (US11; contracts/api.md §Admin). Every route is ADMIN only; every write needs an Idempotency-Key and writes
 * one audit row in its tx. `export.csv` and `bulk-cancel` are registered before `:id` (R§12).
 */
@Controller('admin/events')
@AdminOnly()
export class AdminEventsController {
  constructor(
    @Inject(TOKENS.commandRunner) private readonly runner: CommandRunnerPort,
    @Inject(TOKENS.clock) private readonly clock: Clock,
    @Inject(TOKENS.uow) private readonly uow: UnitOfWork,
    private readonly bulkRunner: BulkRunner,
    private readonly createEvent: AdminCreateEventUseCase,
    private readonly updateEvent: UpdateEventUseCase,
    private readonly cancelEvent: CancelEventUseCase,
    private readonly bulkCancel: BulkCancelEventsUseCase,
    private readonly listEvents: AdminListEventsQuery,
    private readonly getEvent: AdminGetEventQuery,
    private readonly listPromotions: ListPromotionsQuery,
    @Inject(ADMIN_EVENT_READS) private readonly reads: AdminEventReads,
    @Inject(CSV_EXPORT) private readonly csv: CsvExportPort,
    private readonly exportSlot: ExportSlot,
  ) {}

  @Get('export.csv')
  async exportCsv(@Query() query: RawQuery, @Req() req: Request & SeatsRequestFields, @Res() res: Response): Promise<void> {
    const filters = parseEventFilters(query);
    const sort = parseSort(text(query, 'sort'), EVENT_SORT_FIELDS, { field: 'startsAt', dir: 'desc' });
    const lang = parseLang(query);
    // One export at a time per instance: a busy slot answers 429 before anything is read (R§11).
    const release = this.exportSlot.acquire();
    try {
      await this.csv.stream(res, eventsCsvSpec(this.reads, { filters, sort, now: this.clock.now(), lang, actorId: req.user!.id, requestId: req.requestId }));
    } finally {
      release();
    }
  }

  @Get()
  list(@Query() query: RawQuery): Promise<unknown> {
    return this.listEvents.execute(parseEventList(query));
  }

  @Post()
  @UserThrottle('adminWrite')
  async create(
    @Body() body: AdminCreateEventDto,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: Request & SeatsRequestFields,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    // R§3: validation (400) runs before the idempotency claim, so a bad body stores nothing.
    const draft = this.createEvent.prepare(body);
    const actor = actorOf(req);
    return this.send(
      res,
      await this.runner.run<{ id: string; version: number }>(
        { userId: actor.id, key, method: 'POST', route: '/admin/events', hashInput: { body }, requestId: req.requestId },
        async (tx) => ({
          status: 201,
          stored: await this.createEvent.execute(tx, { draft, organizerId: body.organizerId, actor, requestId: req.requestId }),
        }),
        async (stored) => ({ id: stored.id, version: stored.version }),
      ),
    );
  }

  @Post('bulk-cancel')
  @UserThrottle('adminWrite')
  async bulk(
    @Body() body: BulkCancelEventsDto,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: Request & SeatsRequestFields,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    const actor = actorOf(req);
    return this.send(
      res,
      await this.bulkRunner.run(
        { actorId: actor.id, key, route: '/admin/events/bulk-cancel', action: 'cancel', ids: body.ids, requestId: req.requestId },
        this.bulkCancel.item({ actor, requestId: req.requestId }),
      ),
    );
  }

  @Get(':id')
  async one(@Param('id', new UuidParamPipe('id')) id: string, @Res({ passthrough: true }) res: Response): Promise<unknown> {
    const { body, etag } = await this.getEvent.execute(id);
    res.setHeader('ETag', etag);
    return body;
  }

  @Patch(':id')
  @UserThrottle('adminWrite')
  async update(
    @Param('id', new UuidParamPipe('id')) id: string,
    @Body() body: UpdateEventDto,
    @Headers('if-match') ifMatchHeader: string | undefined,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: Request & SeatsRequestFields,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    const ifMatch = parseIfMatch(ifMatchHeader);
    const patch = this.updateEvent.prepare(body);
    const actor = actorOf(req);
    return this.send(
      res,
      await this.runner.run<{ id: string; promotedUserIds: string[] }>(
        {
          userId: actor.id,
          key,
          method: 'PATCH',
          route: '/admin/events/:id',
          hashInput: { id, body, ifMatch },
          admissionEventId: id,
          requestId: req.requestId,
        },
        async (tx) => {
          const r = await this.updateEvent.execute(tx, { id, ifMatch, patch, actor, requestId: req.requestId });
          // R§5: the first response reads the event and the promoted names in this tx; nothing is read after COMMIT.
          const body = await this.getEvent.afterUpdate(r.id, r.promotedUserIds, tx);
          return { status: 200, stored: { id: r.id, promotedUserIds: r.promotedUserIds }, body };
        },
        // R§5: the key stores ids only; a replay reads the event and the promoted names again.
        async (stored) => this.getEvent.afterUpdate(stored.id, stored.promotedUserIds),
      ),
    );
  }

  @Post(':id/cancel')
  @UserThrottle('adminWrite')
  async cancel(
    @Param('id', new UuidParamPipe('id')) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: Request & SeatsRequestFields,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    const actor = actorOf(req);
    return this.send(
      res,
      await this.runner.run<{ id: string; version: number }>(
        { userId: actor.id, key, method: 'POST', route: '/admin/events/:id/cancel', hashInput: { id }, admissionEventId: id, requestId: req.requestId },
        async (tx) => ({ status: 200, stored: await this.cancelEvent.execute(tx, { id, actor, requestId: req.requestId }) }),
        async (stored) => ({ id: stored.id, version: stored.version }),
      ),
    );
  }

  @Get(':id/promotions')
  promotions(@Param('id', new UuidParamPipe('id')) id: string, @Query() query: RawQuery): Promise<unknown> {
    return this.listPromotions.execute(id, parsePromotionParams(query));
  }

  private send(res: Response, result: RunResult): unknown {
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    res.status(result.status);
    return result.body;
  }
}
