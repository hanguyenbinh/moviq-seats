import { Body, Controller, Delete, Get, Headers, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CommandRunnerPort } from '../../shared/application/command-runner';
import { ReadScope, UnitOfWork } from '../../shared/application/unit-of-work';
import { TOKENS } from '../../shared/tokens';
import { Public, UserThrottle } from '../../shared/web/decorators';
import { encodeCursor, isCursorTimestamp, isCursorUuid, parseCursorOf, parseLimit, parsePositiveInt } from '../../shared/web/list-params';
import { UuidParamPipe } from '../../shared/web/validation.pipe';
import { Page } from '../application/event-reads';
import { GetEventQuery } from '../application/get-event.query';
import { GetMyStatusQuery } from '../application/get-my-status.query';
import { AttendeeKey, ListAttendeesQuery } from '../application/list-attendees.query';
import { EventListKey, ListEventsQuery } from '../application/list-events.query';
import { ListWaitlistQuery, WaitlistKey } from '../application/list-waitlist.query';
import { GetManageViewQuery, ManageList, ManageRequest, PromotionKey } from '../application/get-manage-view.query';
import { DomainError } from '../../shared/domain/domain-error';
import { SeatsRequestFields } from '../../shared/web/request';
import { CreateEventUseCase } from '../application/create-event.use-case';
import { RegistrationRepository } from '../application/registration.repository';
import { SignUpUseCase } from '../application/sign-up.use-case';
import { CancelRegistrationUseCase } from '../application/cancel-registration.use-case';
import { EventReads } from '../application/event-reads';
import { EventRepository } from '../application/event.repository';
import { CreateEventDto } from './dto';

export const EVENTS = Symbol('EventRepository');
export const REGISTRATIONS = Symbol('RegistrationRepository');
export const READS = Symbol('EventReads');

export interface SignUpBody {
  status: 'CONFIRMED' | 'WAITLISTED' | 'CANCELLED';
  position?: number;
  version: number;
  alreadySignedUp?: true;
}

export interface CancelBody {
  cancelled: true;
  promotedName: string | null;
  version: number;
}

export interface CreatedEvent {
  id: string;
  title: string;
  startsAt: string;
  capacity: number;
  status: string;
  version: number;
}


/** `If-None-Match` holds this tag (a list, `*`, or a weak form `W/"…"`). */
const matches = (header: string | undefined, etag: string): boolean =>
  !!header && header.split(',').some((t) => t.trim() === '*' || t.trim().replace(/^W\//, '') === etag);

const withCursor = <T>(p: Page<T>) => ({ items: p.items, nextCursor: p.next === null ? null : encodeCursor(p.next) });

const MANAGE_LISTS: readonly ManageList[] = ['attendees', 'waitlist', 'promotions'];

/** `?list=` (default `attendees`) and the cursor key of that list; a key of another list is a bad cursor. */
function manageRequest(list: string | undefined, cursor: string | undefined, limit: number): ManageRequest {
  const kind = list === undefined || list === '' ? 'attendees' : list;
  if (!(MANAGE_LISTS as readonly string[]).includes(kind)) {
    throw new DomainError('VALIDATION_FAILED', {}, [{ field: 'list', rule: 'oneOf', params: { values: MANAGE_LISTS } }]);
  }
  if (kind === 'waitlist') {
    return { list: kind, limit, after: parseCursorOf<WaitlistKey>(cursor, (k) => typeof k.seq === 'number' && Number.isSafeInteger(k.seq)) };
  }
  if (kind === 'promotions') return { list: kind, limit, after: parseCursorOf<PromotionKey>(cursor, (k) => isCursorUuid(k.id)) };
  return { list: 'attendees', limit, after: parseCursorOf<AttendeeKey>(cursor, (k) => isCursorTimestamp(k.at) && isCursorUuid(k.id)) };
}

/** `/events` (US2, US3). Organizers cannot edit or delete (FR-006): no PATCH / DELETE routes, so they answer 404. */
@Controller('events')
export class EventsController {
  constructor(
    private readonly createEvent: CreateEventUseCase,
    @Inject(TOKENS.commandRunner) private readonly runner: CommandRunnerPort,
    @Inject(TOKENS.uow) private readonly uow: UnitOfWork,
    @Inject(EVENTS) private readonly events: EventRepository,
    private readonly getEvent: GetEventQuery,
    private readonly getMyStatus: GetMyStatusQuery,
    private readonly listEvents: ListEventsQuery,
    private readonly listAttendees: ListAttendeesQuery,
    private readonly listWaitlist: ListWaitlistQuery,
    private readonly signUpUseCase: SignUpUseCase,
    @Inject(REGISTRATIONS) private readonly registrations: RegistrationRepository,
    @Inject(READS) private readonly reads: EventReads,
    private readonly cancelUseCase: CancelRegistrationUseCase,
    private readonly manageView: GetManageViewQuery,
  ) {}

  @Get()
  @Public()
  async list(@Query('cursor') cursor?: string, @Query('limit') limit?: string): Promise<unknown> {
    const after = parseCursorOf<EventListKey>(cursor, (k) => isCursorTimestamp(k.startsAt) && isCursorUuid(k.id));
    return withCursor(await this.listEvents.execute({ after, raw: cursor ?? '-' }, parseLimit(limit)));
  }

  @Get(':id')
  @Public()
  async one(
    @Param('id', new UuidParamPipe('id')) id: string,
    @Query('minVersion') minVersion: string | undefined,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    const min = minVersion === undefined ? undefined : parsePositiveInt(minVersion, 'minVersion');
    const { body, etag } = await this.getEvent.execute(id, min);
    return this.conditional(res, ifNoneMatch, etag, body);
  }

  /** Private: never cached by anyone (no-store by default, R§11) and varies by caller. */
  @Get(':id/me')
  async mine(
    @Param('id', new UuidParamPipe('id')) id: string,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Req() req: Request & SeatsRequestFields,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    res.setHeader('Vary', 'Authorization');
    const { body, etag } = await this.getMyStatus.execute(id, req.user!.id);
    return this.conditional(res, ifNoneMatch, etag, body);
  }

  @Get(':id/attendees')
  @Public()
  async attendees(
    @Param('id', new UuidParamPipe('id')) id: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ): Promise<unknown> {
    const after = parseCursorOf<AttendeeKey>(cursor, (k) => isCursorTimestamp(k.at) && isCursorUuid(k.id));
    return withCursor(await this.listAttendees.execute(id, { after, raw: cursor ?? '-' }, parseLimit(limit)));
  }

  @Get(':id/waitlist')
  @Public()
  async waitlist(
    @Param('id', new UuidParamPipe('id')) id: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ): Promise<unknown> {
    const after = parseCursorOf<WaitlistKey>(cursor, (k) => typeof k.seq === 'number' && Number.isSafeInteger(k.seq));
    return withCursor(await this.listWaitlist.execute(id, { after, raw: cursor ?? '-' }, parseLimit(limit)));
  }

  /** Private (no-store by default, R§11): the organizer or an admin; emails included (FR-019). */
  @Get(':id/manage')
  async manage(
    @Param('id', new UuidParamPipe('id')) id: string,
    @Req() req: Request & SeatsRequestFields,
    @Query('list') list?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ): Promise<unknown> {
    // Same order as the public lists: bad parameters (400) before the event is read (404) and the owner check (403).
    const request = manageRequest(list, cursor, parseLimit(limit));
    return withCursor(await this.manageView.execute(id, req.user!, request));
  }

  private conditional(res: Response, ifNoneMatch: string | undefined, etag: string, body: unknown): unknown {
    res.setHeader('ETag', etag);
    if (matches(ifNoneMatch, etag)) {
      res.status(304);
      return undefined;
    }
    return body;
  }

  @Post()
  @UserThrottle('createEvent')
  async create(
    @Body() body: CreateEventDto,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: Request & SeatsRequestFields,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    // R§3: validation (400) runs before the idempotency claim, so a bad body stores nothing.
    const draft = this.createEvent.prepare(body);
    const userId = req.user!.id;
    const result = await this.runner.run<{ id: string }>(
      { userId, key, method: 'POST', route: '/events', hashInput: { body }, requestId: req.requestId },
      async (tx) => {
        const event = await this.createEvent.execute(tx, { draft, userId, requestId: req.requestId, actor: { id: userId, tokenVersion: req.user!.tokenVersion } });
        const s = event.snapshot();
        // R§5: the first response is the event written in this tx; nothing is read after COMMIT.
        return { status: 201, stored: { id: s.id }, body: this.presentCreated(s) };
      },
      // R§5: the key stores ids only; a replay reads the event again.
      async (stored) => this.present(stored.id),
    );
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    res.status(result.status);
    return result.body;
  }

  @Post(':id/registrations')
  @UserThrottle('seats')
  async signUp(
    @Param('id', new UuidParamPipe('id')) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: Request & SeatsRequestFields,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    const user = req.user!;
    const result = await this.runner.run<{ registrationId: string; alreadySignedUp: boolean }>(
      {
        userId: user.id,
        key,
        method: 'POST',
        route: '/events/:id/registrations',
        hashInput: { id },
        admissionEventId: id,
        requestId: req.requestId,
      },
      async (tx) => {
        const r = await this.signUpUseCase.execute(tx, { eventId: id, user, requestId: req.requestId });
        // R§5: the first response is built from rows read in this tx (the version is the one the use case wrote).
        const body = await this.presentSignUp(tx, id, r.registrationId, r.alreadySignedUp, r.version);
        return { status: r.alreadySignedUp ? 200 : 201, stored: { registrationId: r.registrationId, alreadySignedUp: r.alreadySignedUp }, body };
      },
      // R§5: the key stores ids only; a replay reads status, position and version again.
      async (stored) => this.presentSignUp(this.uow.read(), id, stored.registrationId, stored.alreadySignedUp),
    );
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    res.status(result.status);
    return result.body;
  }

  @Delete(':id/registrations/me')
  @UserThrottle('seats')
  async cancel(
    @Param('id', new UuidParamPipe('id')) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: Request & SeatsRequestFields,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    const user = req.user!;
    const result = await this.runner.run<{ promotedRegistrationId: string | null; version: number }>(
      {
        userId: user.id,
        key,
        method: 'DELETE',
        route: '/events/:id/registrations/me',
        hashInput: { id },
        admissionEventId: id,
        requestId: req.requestId,
      },
      async (tx) => {
        const stored = await this.cancelUseCase.execute(tx, { eventId: id, user, requestId: req.requestId });
        // R§5: the first response reads the promoted person's name in this tx.
        return { status: 200, stored, body: await this.presentCancel(tx, stored.promotedRegistrationId, stored.version) };
      },
      // R§5: the key stores ids only; a replay reads the promoted person's name again.
      async (stored) => this.presentCancel(this.uow.read(), stored.promotedRegistrationId, stored.version),
    );
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    res.status(result.status);
    return result.body;
  }

  private async presentCancel(scope: ReadScope, promotedRegistrationId: string | null, version: number): Promise<CancelBody> {
    if (!promotedRegistrationId) return { cancelled: true, promotedName: null, version };
    const r = (await this.registrations.findById(scope, promotedRegistrationId))!.snapshot();
    return { cancelled: true, promotedName: await this.reads.userName(scope, r.userId), version };
  }

  /** `version`: the one the use case wrote (first response); absent on a replay, which reads it again. */
  private async presentSignUp(scope: ReadScope, eventId: string, registrationId: string, alreadySignedUp: boolean, version?: number): Promise<SignUpBody> {
    const r = (await this.registrations.findById(scope, registrationId))!.snapshot();
    const position = r.status === 'WAITLISTED' ? 1 + (await this.reads.waitlistedBefore(scope, eventId, r.seq)) : undefined;
    return {
      status: r.status,
      ...(position === undefined ? {} : { position }),
      version: version ?? (await this.reads.head(scope, eventId))!.version,
      ...(alreadySignedUp ? { alreadySignedUp: true as const } : {}),
    };
  }

  private async present(id: string): Promise<CreatedEvent> {
    return this.presentCreated((await this.events.findById(this.uow.read(), id))!.snapshot());
  }

  private presentCreated(s: { id: string; title: string; startsAt: Date; capacity: number; status: string; version: number }): CreatedEvent {
    return { id: s.id, title: s.title, startsAt: s.startsAt.toISOString(), capacity: s.capacity, status: s.status, version: s.version };
  }
}
