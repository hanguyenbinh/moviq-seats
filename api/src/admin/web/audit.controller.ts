import { Controller, Get, Query } from '@nestjs/common';
import { encodeCursor } from '../../shared/web/list-params';
import { AdminOnly } from '../../shared/web/roles';
import { AuditItem, ListAuditQuery } from '../application/queries/list-audit.query';
import { parseAuditList } from './ops-list-params';
import type { RawQuery } from './user-list-params';

/** `GET /admin/audit` (contracts/api.md §Admin): cursor page, no total. */
@Controller('admin/audit')
@AdminOnly()
export class AuditController {
  constructor(private readonly audit: ListAuditQuery) {}

  @Get()
  async list(@Query() query: RawQuery): Promise<{ items: AuditItem[]; nextCursor: string | null }> {
    const page = await this.audit.execute(parseAuditList(query));
    return { items: page.items, nextCursor: page.next === null ? null : encodeCursor(page.next) };
  }
}
