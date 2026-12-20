import { Controller, Get, Query } from '@nestjs/common';
import { AdminOnly } from '../../shared/web/roles';
import { DashboardQuery, DashboardView } from '../application/queries/dashboard.query';
import { parseTz } from './ops-list-params';
import type { RawQuery } from './user-list-params';

/** `GET /admin/dashboard?tz` (contracts/api.md §Admin). */
@Controller('admin/dashboard')
@AdminOnly()
export class DashboardController {
  constructor(private readonly dashboard: DashboardQuery) {}

  @Get()
  one(@Query() query: RawQuery): Promise<DashboardView> {
    return this.dashboard.execute(parseTz(query));
  }
}
