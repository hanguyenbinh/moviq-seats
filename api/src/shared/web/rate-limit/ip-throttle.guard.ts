import { CanActivate, ExecutionContext, Inject, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { RATE_STORE, RateStore } from '../../application/rate-store';
import { applyLimit } from './apply-limit';
import { RateRule, RateLimit } from './profiles';

export const IP_THROTTLE = 'seats:ipThrottle';
export const RATE_LIMITS = Symbol('RateLimits');

/** Global guard, first in the pipeline (R§3 step 2): every route by `req.ip` (trust proxy 1), plus a route rule. */
@Injectable()
export class IpThrottleGuard implements CanActivate {
  constructor(
    @Inject(RATE_STORE) private readonly store: RateStore,
    @Inject(RATE_LIMITS) private readonly limits: Record<RateRule, RateLimit>,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request>();
    const res = ctx.switchToHttp().getResponse<Response>();
    const ip = req.ip ?? 'unknown';
    await applyLimit(this.store, res, `ip:ipAny:${ip}`, this.limits.ipAny);
    const rule = this.reflector.getAllAndOverride<RateRule | undefined>(IP_THROTTLE, [ctx.getHandler(), ctx.getClass()]);
    if (rule) await applyLimit(this.store, res, `ip:${rule}:${ip}`, this.limits[rule]);
    return true;
  }
}

/** Route rule of R§11 counted per IP by IpThrottleGuard, on top of `ipAny`. */
export const IpThrottle = (rule: RateRule) => SetMetadata(IP_THROTTLE, rule);
