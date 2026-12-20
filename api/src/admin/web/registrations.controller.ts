import { Body, Controller, Delete, Get, Headers, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CommandRunnerPort, RunResult, validateKey } from '../../shared/application/command-runner';
import { ReadScope, UnitOfWork } from '../../shared/application/unit-of-work';
import { DomainError } from '../../shared/domain/domain-error';
import { TOKENS } from '../../shared/tokens';
import { UserThrottle } from '../../shared/web/decorators';
import { ExportSlot } from '../../shared/web/rate-limit/export-slot';
import { SeatsRequestFields } from '../../shared/web/request';
import { AdminOnly } from '../../shared/web/roles';
import { UuidParamPipe } from '../../shared/web/validation.pipe';
import { RegistrationRepository } from '../../events/application/registration.repository';
import { REGISTRATIONS } from '../../events/web/events.controller';
import { BulkRunner } from '../application/bulk-runner';
import { CsvExportPort } from '../application/csv';
import { ADMIN_EVENT_READS, AdminEventReads } from '../application/event-reads';
import { AddRegistrationUseCase } from '../application/events/add-registration.use-case';
import { BulkRemoveRegistrationsUseCase } from '../application/events/bulk-remove-registrations.use-case';
import { registrationsCsvSpec } from '../application/events/export-registrations';
import { RemoveRegistrationUseCase } from '../application/events/remove-registration.use-case';
import { ListEventRegistrationsQuery } from '../application/queries/list-event-registrations.query';
import { AdminActor } from '../application/users/user-batch';
import { parseEventRegistrationFilters, parseEventRegistrationParams, parseLang } from './event-list-params';
import { AddRegistrationDto, BulkRemoveRegistrationsDto } from './events.dto';
import { CSV_EXPORT } from './users.controller';
import type { RawQuery } from './user-list-params';

type AdminRequest = Request & SeatsRequestFields;

const actorOf = (req: AdminRequest): AdminActor => ({ id: req.user!.id, tokenVersion: req.user!.tokenVersion });

/**
 * `/admin/events/:id/registrations` (US11; contracts/api.md §Admin). Every route is ADMIN only; every write needs an
 * Idempotency-Key and writes one audit row in its tx. `export.csv` and `bulk-remove` are registered before the id route (R§12).
 */
@Controller('admin/events/:id/registrations')
@AdminOnly()
export class AdminRegistrationsController {
  constructor(
    @Inject(TOKENS.commandRunner) private readonly runner: CommandRunnerPort,
    @Inject(TOKENS.uow) private readonly uow: UnitOfWork,
    private readonly bulkRunner: BulkRunner,
    private readonly addRegistration: AddRegistrationUseCase,
    private readonly removeRegistration: RemoveRegistrationUseCase,
    private readonly bulkRemove: BulkRemoveRegistrationsUseCase,
    private readonly listRegistrations: ListEventRegistrationsQuery,
    @Inject(ADMIN_EVENT_READS) private readonly reads: AdminEventReads,
    @Inject(REGISTRATIONS) private readonly registrations: RegistrationRepository,
    @Inject(CSV_EXPORT) private readonly csv: CsvExportPort,
    private readonly exportSlot: ExportSlot,
  ) {}

  @Get('export.csv')
  async exportCsv(
    @Param('id', new UuidParamPipe('id')) id: string,
    @Query() query: RawQuery,
    @Req() req: Request & SeatsRequestFields,
    @Res() res: Response,
  ): Promise<void> {
    const filters = parseEventRegistrationFilters(query);
    const lang = parseLang(query);
    // One export at a time per instance: a busy slot answers 429 before anything is read (R§11).
    const release = this.exportSlot.acquire();
    try {
      await this.csv.stream(res, registrationsCsvSpec(this.reads, { eventId: id, filters, lang, actorId: req.user!.id, requestId: req.requestId }));
    } finally {
      release();
    }
  }

  @Get()
  list(@Param('id', new UuidParamPipe('id')) id: string, @Query() query: RawQuery): Promise<unknown> {
    return this.listRegistrations.execute(id, parseEventRegistrationParams(query));
  }

  @Post()
  @UserThrottle('adminWrite')
  async add(
    @Param('id', new UuidParamPipe('id')) id: string,
    @Body() body: AddRegistrationDto,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: Request & SeatsRequestFields,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    const actor = actorOf(req);
    return this.send(
      res,
      await this.runner.run<{ registrationId: string; version: number }>(
        {
          userId: actor.id,
          key,
          method: 'POST',
          route: '/admin/events/:id/registrations',
          hashInput: { id, body },
          admissionEventId: id,
          requestId: req.requestId,
        },
        async (tx) => {
          const r = await this.addRegistration.execute(tx, { eventId: id, userId: body.userId, actor, requestId: req.requestId });
          // R§5: the first response reads status and position in this tx; nothing is read after COMMIT.
          const first = await this.presentAdd(tx, id, r.registrationId, r.version);
          return { status: 201, stored: { registrationId: r.registrationId, version: r.version }, body: first };
        },
        // R§5: the key stores ids only; a replay reads status and position again.
        async (stored) => this.presentAdd(this.uow.read(), id, stored.registrationId, stored.version),
      ),
    );
  }

  @Post('bulk-remove')
  @UserThrottle('adminWrite')
  async bulk(
    @Param('id', new UuidParamPipe('id')) id: string,
    @Body() body: BulkRemoveRegistrationsDto,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: Request & SeatsRequestFields,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    // R§3: a bad Idempotency-Key (400) is answered before the event is read (404), as on the sibling bulk routes.
    validateKey(key);
    if (!(await this.reads.find(this.uow.read(), id))) throw new DomainError('NOT_FOUND');
    const actor = actorOf(req);
    return this.send(
      res,
      await this.bulkRunner.run(
        // The outer claim covers the event too: the same ids on another event are another request.
        { actorId: actor.id, key, route: '/admin/events/:id/registrations/bulk-remove', action: `remove:${id}`, ids: body.registrationIds, requestId: req.requestId },
        this.bulkRemove.item(id, { actor, requestId: req.requestId }),
      ),
    );
  }

  @Delete(':registrationId')
  @UserThrottle('adminWrite')
  async remove(
    @Param('id', new UuidParamPipe('id')) id: string,
    @Param('registrationId', new UuidParamPipe('registrationId')) registrationId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: Request & SeatsRequestFields,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    const actor = actorOf(req);
    return this.send(
      res,
      await this.runner.run<{ promotedUserId: string | null; version: number }>(
        {
          userId: actor.id,
          key,
          method: 'DELETE',
          route: '/admin/events/:id/registrations/:registrationId',
          hashInput: { id, registrationId },
          admissionEventId: id,
          requestId: req.requestId,
        },
        async (tx) => ({
          status: 200,
          stored: await this.removeRegistration.execute(tx, { eventId: id, registrationId, actor, requestId: req.requestId }),
        }),
        async (stored) => ({ promotedUserId: stored.promotedUserId, version: stored.version }),
      ),
    );
  }

  private async presentAdd(scope: ReadScope, eventId: string, registrationId: string, version: number): Promise<unknown> {
    const r = (await this.registrations.findById(scope, registrationId))!.snapshot();
    const position = r.status === 'WAITLISTED' ? await this.reads.waitlistPosition(scope, eventId, r.seq) : undefined;
    return { id: r.id, status: r.status, ...(position === undefined ? {} : { position }), version };
  }

  private send(res: Response, result: RunResult): unknown {
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    res.status(result.status);
    return result.body;
  }
}
