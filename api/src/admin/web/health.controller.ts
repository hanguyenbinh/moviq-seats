import { Controller, Get } from '@nestjs/common';
import { AdminOnly } from '../../shared/web/roles';
import { HealthQuery, HealthView } from '../application/queries/health.query';

/** `GET /admin/health` (contracts/api.md §Admin); the public `GET /health` probe stays in shared/web. */
@Controller('admin/health')
@AdminOnly()
export class AdminHealthController {
  constructor(private readonly health: HealthQuery) {}

  @Get()
  one(): Promise<HealthView> {
    return this.health.execute();
  }
}
