import { Controller, Get, Inject, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from './decorators';

export const HEALTH_PROBE = Symbol('HealthProbe');

/** Checks the stores the API needs; true when both answer. */
export interface HealthProbe {
  ok(): Promise<boolean>;
}

/** `GET /api/health` → 200 `{status:"ok"}` / 503 `{status:"down"}` (T037). */
@Controller('health')
export class HealthController {
  constructor(@Inject(HEALTH_PROBE) private readonly probe: HealthProbe) {}

  @Get()
  @Public()
  async health(@Res({ passthrough: true }) res: Response): Promise<{ status: 'ok' | 'down' }> {
    const ok = await this.probe.ok().catch(() => false);
    res.status(ok ? 200 : 503);
    return { status: ok ? 'ok' : 'down' };
  }
}
