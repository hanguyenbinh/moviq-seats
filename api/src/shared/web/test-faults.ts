import { Body, CallHandler, Controller, ExecutionContext, Inject, Injectable, NestInterceptor, Post } from '@nestjs/common';
import type { Request, Response } from 'express';
import type Redis from 'ioredis';
import { Observable, mergeMap } from 'rxjs';
import { DomainError } from '../domain/domain-error';
import { TOKENS } from '../tokens';
import { Public } from './decorators';

/** Redis key of a fault switch: `seats:v1:fault:{route}` (T011). */
// The literal is the cache prefix `seats:v1:` (redis.client.ts) + `fault:`; web code may not import infrastructure (R-section 2).
export const FAULT_KEY_PREFIX = 'seats:v1:fault:';

/** Routes a test can break, by name. The match is on the Express route pattern (the `/api` prefix is ignored). */
const FAULT_ROUTES: Record<string, { method: string; path: string }> = {
  signup: { method: 'POST', path: '/events/:id/registrations' },
};

const MAX_TIMES = 100;
const KEY_TTL_SEC = 600;

/** Takes one unit of the counter if it is above 0; 1 when a unit was taken, else 0 (atomic). */
const TAKE_ONE = `local v = tonumber(redis.call('GET', KEYS[1]))
if v and v > 0 then redis.call('DECR', KEYS[1]) return 1 end
return 0`;

/**
 * `POST /api/test/faults {route, times}` (T011). Registered only when `NODE_ENV=e2e`; in every other environment the
 * route does not exist (404).
 */
@Controller('test/faults')
export class TestFaultsController {
  constructor(@Inject(TOKENS.redis) private readonly redis: Redis) {}

  @Post()
  @Public()
  async arm(@Body() body: { route?: unknown; times?: unknown } | null): Promise<{ armed: string; times: number }> {
    const route = body?.route;
    const times = body?.times;
    if (typeof route !== 'string' || !(route in FAULT_ROUTES)) {
      throw new DomainError('VALIDATION_FAILED', {}, [{ field: 'route', rule: 'oneOf', params: { values: Object.keys(FAULT_ROUTES) } }]);
    }
    if (typeof times !== 'number' || !Number.isInteger(times) || times < 1 || times > MAX_TIMES) {
      throw new DomainError('VALIDATION_FAILED', {}, [{ field: 'times', rule: 'integer', params: { min: 1, max: MAX_TIMES } }]);
    }
    await this.redis.set(`${FAULT_KEY_PREFIX}${route}`, String(times), 'EX', KEY_TTL_SEC);
    return { armed: route, times };
  }
}

/**
 * When a switch is armed for the matched route and the handler succeeded (the commit is done), destroys the socket
 * instead of sending the response: the client sees a dropped connection, nginx answers 502 (T011). A failing handler
 * leaves the counter alone; a Redis error lets the response go out.
 */
@Injectable()
export class FaultInterceptor implements NestInterceptor {
  constructor(@Inject(TOKENS.redis) private readonly redis: Redis) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = ctx.switchToHttp();
    const req = http.getRequest<Request>();
    const name = Object.keys(FAULT_ROUTES).find((n) => {
      const f = FAULT_ROUTES[n];
      return req.method === f.method && typeof req.route?.path === 'string' && (req.route.path as string).endsWith(f.path);
    });
    if (!name) return next.handle();
    return next.handle().pipe(
      mergeMap(async (value: unknown) => {
        try {
          const taken = await this.redis.eval(TAKE_ONE, 1, `${FAULT_KEY_PREFIX}${name}`);
          if (taken === 1) http.getResponse<Response>().socket?.destroy();
        } catch {
          // a broken switch must not break the request
        }
        return value;
      }),
    );
  }
}
