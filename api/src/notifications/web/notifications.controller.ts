import { Body, Controller, Get, Headers, HttpCode, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { SeatsRequestFields } from '../../shared/web/request';
import { encodeCursor, isCursorTimestamp, isCursorUuid, parseCursorOf, parseLimit } from '../../shared/web/list-params';
import { ListNotificationsQuery } from '../application/list-notifications.query';
import { MarkReadUseCase } from '../application/mark-read.use-case';
import { NotificationKey } from '../application/notification.repository';
import { MarkReadDto } from './notifications.dto';


/** Same matching as `EventsController.conditional`: a list, `*`, or a weak form `W/"…"`. */
const matches = (header: string | undefined, etag: string): boolean =>
  !!header && header.split(',').some((t) => t.trim() === '*' || t.trim().replace(/^W\//, '') === etag);

/** `/notifications` (US7, contracts/api.md §Events). Private: `Cache-Control: no-store` comes from the interceptor (R§11). */
@Controller('notifications')
export class NotificationsController {
  constructor(
    private readonly list: ListNotificationsQuery,
    private readonly markRead: MarkReadUseCase,
  ) {}

  @Get()
  async items(
    @Req() req: Request & SeatsRequestFields,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ): Promise<unknown> {
    const after = parseCursorOf<NotificationKey>(cursor, (k) => isCursorTimestamp(k.at) && isCursorUuid(k.id));
    const page = await this.list.execute(req.user!.id, after, parseLimit(limit));
    res.setHeader('ETag', page.etag);
    if (matches(ifNoneMatch, page.etag)) {
      res.status(304);
      return undefined;
    }
    return {
      items: page.items.map((n) => ({
        id: n.id,
        kind: n.kind,
        messageKey: n.messageKey,
        params: n.params,
        occurredAt: n.occurredAt.toISOString(),
        readAt: n.readAt === null ? null : n.readAt.toISOString(),
      })),
      unread: page.unread,
      nextCursor: page.next === null ? null : encodeCursor(page.next),
    };
  }

  @Post('read')
  @HttpCode(204)
  async read(@Body() body: MarkReadDto, @Req() req: Request & SeatsRequestFields): Promise<void> {
    await this.markRead.execute({ userId: req.user!.id, ids: body.ids ?? null });
  }
}
