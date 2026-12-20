import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { RATE_STORE, RateStore } from '../../application/rate-store';
import { USER_THROTTLE, UserThrottleRule } from '../decorators';
import { SeatsRequestFields } from '../request';
import { applyLimit } from './apply-limit';
import { RATE_LIMITS } from './ip-throttle.guard';
import { RateLimit, RateRule } from './profiles';

/** Per-user limits of R§11 on routes marked `@UserThrottle(rule)` (R§3 step 5, after auth). */
@Injectable()
export class UserThrottleGuard implements CanActivate {
  constructor(
    @Inject(RATE_STORE) private readonly store: RateStore,
    @Inject(RATE_LIMITS) private readonly limits: Record<RateRule, RateLimit>,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const rule = this.reflector.getAllAndOverride<UserThrottleRule | undefined>(USER_THROTTLE, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    const req = ctx.switchToHttp().getRequest<Request & SeatsRequestFields>();
    if (!rule || !req.user) return true;
    await applyLimit(this.store, ctx.switchToHttp().getResponse<Response>(), `user:${rule}:${req.user.id}`, this.limits[rule]);
    return true;
  }
}
