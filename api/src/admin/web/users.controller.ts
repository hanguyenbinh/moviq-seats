import { Body, Controller, Delete, Get, Headers, Inject, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CommandRunnerPort, RunResult } from '../../shared/application/command-runner';
import { TOKENS } from '../../shared/tokens';
import { DomainError } from '../../shared/domain/domain-error';
import { UserThrottle } from '../../shared/web/decorators';
import { parseIfMatch } from '../../shared/web/if-match';
import { parseSort } from '../../shared/web/list-params';
import { ExportSlot } from '../../shared/web/rate-limit/export-slot';
import { SeatsRequestFields } from '../../shared/web/request';
import { AdminOnly } from '../../shared/web/roles';
import { UuidParamPipe } from '../../shared/web/validation.pipe';
import { BulkRunner } from '../application/bulk-runner';
import { CsvExportPort } from '../application/csv';
import { GetUserQuery } from '../application/queries/get-user.query';
import { ListUserRegistrationsQuery } from '../application/queries/list-user-registrations.query';
import { ListUsersQuery } from '../application/queries/list-users.query';
import { BulkUsersUseCase } from '../application/users/bulk-users.use-case';
import { CreateUserUseCase } from '../application/users/create-user.use-case';
import { DeleteUserUseCase } from '../application/users/delete-user.use-case';
import { DisableUserUseCase } from '../application/users/disable-user.use-case';
import { EnableUserUseCase } from '../application/users/enable-user.use-case';
import { usersCsvSpec } from '../application/users/export-users';
import { ResetPasswordUseCase } from '../application/users/reset-password.use-case';
import { UpdateUserUseCase } from '../application/users/update-user.use-case';
import { AdminActor } from '../application/users/user-batch';
import { USER_SORT_FIELDS, USER_READS, UserReads } from '../application/user-reads';
import { BulkUsersDto, CreateUserDto, ResetPasswordDto, UpdateUserDto } from './users.dto';
import { parseRegistrationParams, parseUserFilters, parseUserList, text } from './user-list-params';
import type { RawQuery } from './user-list-params';

export const CSV_EXPORT = Symbol('CsvExport');

type AdminRequest = Request & SeatsRequestFields;

const actorOf = (req: AdminRequest): AdminActor => ({ id: req.user!.id, tokenVersion: req.user!.tokenVersion });

/**
 * `/admin/users` (US11; contracts/api.md §Admin). Every route is ADMIN only; every write needs an Idempotency-Key and
 * writes one audit row in its tx. Write responses carry ids and state, never an email (R§13). `export.csv` is registered
 * before `:id` (R§12).
 */
@Controller('admin/users')
@AdminOnly()
export class UsersController {
  constructor(
    @Inject(TOKENS.commandRunner) private readonly runner: CommandRunnerPort,
    private readonly bulkRunner: BulkRunner,
    private readonly createUser: CreateUserUseCase,
    private readonly updateUser: UpdateUserUseCase,
    private readonly disableUser: DisableUserUseCase,
    private readonly enableUser: EnableUserUseCase,
    private readonly resetPassword: ResetPasswordUseCase,
    private readonly deleteUser: DeleteUserUseCase,
    private readonly bulkUsers: BulkUsersUseCase,
    private readonly listUsers: ListUsersQuery,
    private readonly getUser: GetUserQuery,
    private readonly listRegistrations: ListUserRegistrationsQuery,
    @Inject(USER_READS) private readonly reads: UserReads,
    @Inject(CSV_EXPORT) private readonly csv: CsvExportPort,
    private readonly exportSlot: ExportSlot,
  ) {}

  @Get('export.csv')
  async exportCsv(@Query() query: RawQuery, @Req() req: Request & SeatsRequestFields, @Res() res: Response): Promise<void> {
    const filters = parseUserFilters(query);
    const sort = parseSort(text(query, 'sort'), USER_SORT_FIELDS, { field: 'createdAt', dir: 'desc' });
    const lang = query.lang === undefined || query.lang === '' ? 'en' : query.lang;
    if (lang !== 'en' && lang !== 'vi') {
      throw new DomainError('VALIDATION_FAILED', {}, [{ field: 'lang', rule: 'oneOf', params: { values: ['en', 'vi'] } }]);
    }
    // One export at a time per instance: a busy slot answers 429 before anything is read (R§11).
    const release = this.exportSlot.acquire();
    try {
      await this.csv.stream(res, usersCsvSpec(this.reads, { filters, sort, lang, actorId: req.user!.id, requestId: req.requestId }));
    } finally {
      release();
    }
  }

  @Get()
  list(@Query() query: RawQuery): Promise<unknown> {
    return this.listUsers.execute(parseUserList(query));
  }

  @Post()
  @UserThrottle('adminWrite')
  async create(
    @Body() body: CreateUserDto,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: Request & SeatsRequestFields,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    const draft = await this.createUser.prepare(body);
    const actor = actorOf(req);
    return this.send(
      res,
      await this.runner.run<{ id: string }>(
        { userId: actor.id, key, method: 'POST', route: '/admin/users', hashInput: { body }, requestId: req.requestId },
        async (tx) => ({ status: 201, stored: await this.createUser.execute(tx, { draft, actor, requestId: req.requestId }) }),
        async (stored) => ({ id: stored.id }),
      ),
    );
  }

  @Post('bulk')
  @UserThrottle('adminWrite')
  async bulk(
    @Body() body: BulkUsersDto,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: Request & SeatsRequestFields,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    const actor = actorOf(req);
    return this.send(
      res,
      await this.bulkRunner.run(
        { actorId: actor.id, key, route: '/admin/users/bulk', action: body.action, ids: body.ids, requestId: req.requestId },
        this.bulkUsers.item(body.action, { actor, requestId: req.requestId }),
      ),
    );
  }

  @Get(':id')
  async one(@Param('id', new UuidParamPipe('id')) id: string, @Res({ passthrough: true }) res: Response): Promise<unknown> {
    const { body, etag } = await this.getUser.execute(id);
    res.setHeader('ETag', etag);
    return body;
  }

  @Patch(':id')
  @UserThrottle('adminWrite')
  async update(
    @Param('id', new UuidParamPipe('id')) id: string,
    @Body() body: UpdateUserDto,
    @Headers('if-match') ifMatchHeader: string | undefined,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: Request & SeatsRequestFields,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    const ifMatch = parseIfMatch(ifMatchHeader);
    const patch = this.updateUser.prepare(body);
    const actor = actorOf(req);
    return this.send(
      res,
      await this.runner.run<{ id: string; detailsVersion: number }>(
        { userId: actor.id, key, method: 'PATCH', route: '/admin/users/:id', hashInput: { id, body, ifMatch }, requestId: req.requestId },
        async (tx) => {
          const r = await this.updateUser.execute(tx, { id, ifMatch, patch, actor, requestId: req.requestId });
          return { status: 200, stored: { id: r.id, detailsVersion: r.detailsVersion } };
        },
        async (stored) => stored,
      ),
    );
  }

  @Post(':id/disable')
  @UserThrottle('adminWrite')
  async disable(
    @Param('id', new UuidParamPipe('id')) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: Request & SeatsRequestFields,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    const actor = actorOf(req);
    return this.send(
      res,
      await this.runner.run<{ id: string; status: string }>(
        { userId: actor.id, key, method: 'POST', route: '/admin/users/:id/disable', hashInput: { id }, requestId: req.requestId },
        async (tx) => {
          const r = await this.disableUser.execute(tx, { id, actor, requestId: req.requestId });
          return { status: 200, stored: { id: r.id, status: r.status } };
        },
        async (stored) => stored,
      ),
    );
  }

  @Post(':id/enable')
  @UserThrottle('adminWrite')
  async enable(
    @Param('id', new UuidParamPipe('id')) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: Request & SeatsRequestFields,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    const actor = actorOf(req);
    return this.send(
      res,
      await this.runner.run<{ id: string; status: string }>(
        { userId: actor.id, key, method: 'POST', route: '/admin/users/:id/enable', hashInput: { id }, requestId: req.requestId },
        async (tx) => {
          const r = await this.enableUser.execute(tx, { id, actor, requestId: req.requestId });
          return { status: 200, stored: { id: r.id, status: r.status } };
        },
        async (stored) => stored,
      ),
    );
  }

  @Post(':id/reset-password')
  @UserThrottle('adminWrite')
  async reset(
    @Param('id', new UuidParamPipe('id')) id: string,
    @Body() body: ResetPasswordDto,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: Request & SeatsRequestFields,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    const passwordHash = await this.resetPassword.prepare(body.temporaryPassword);
    const actor = actorOf(req);
    return this.send(
      res,
      await this.runner.run<{ id: string }>(
        { userId: actor.id, key, method: 'POST', route: '/admin/users/:id/reset-password', hashInput: { id, body }, requestId: req.requestId },
        async (tx) => ({ status: 204, stored: await this.resetPassword.execute(tx, { id, passwordHash, actor, requestId: req.requestId }) }),
        async () => undefined,
      ),
    );
  }

  @Delete(':id')
  @UserThrottle('adminWrite')
  async remove(
    @Param('id', new UuidParamPipe('id')) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: Request & SeatsRequestFields,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    const actor = actorOf(req);
    return this.send(
      res,
      await this.runner.run<{ id: string }>(
        { userId: actor.id, key, method: 'DELETE', route: '/admin/users/:id', hashInput: { id }, requestId: req.requestId },
        async (tx) => {
          const r = await this.deleteUser.execute(tx, { id, actor, requestId: req.requestId });
          return { status: 202, stored: { id: r.id } };
        },
        async (stored) => ({ id: stored.id }),
      ),
    );
  }

  @Get(':id/registrations')
  registrations(@Param('id', new UuidParamPipe('id')) id: string, @Query() query: RawQuery): Promise<unknown> {
    return this.listRegistrations.execute(id, parseRegistrationParams(query));
  }

  private send(res: Response, result: RunResult): unknown {
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    res.status(result.status);
    return result.body;
  }
}
