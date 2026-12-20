import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { EntityManager } from '@mikro-orm/postgresql';
import { IncomingMessage } from 'node:http';
import { loadConfig } from './config';
import { PgEventReads } from './events/infrastructure/pg-event-reads';
import { EventEntity } from './events/infrastructure/persistence/event.entity';
import { AuthController } from './identity/web/auth.controller';
import { attachEm } from './shared/infrastructure/db/em-of';
import { parseEnvelope } from './shared/infrastructure/cache/envelope';
import { limitsFor } from './shared/web/rate-limit/profiles';
import { IpThrottleGuard } from './shared/web/rate-limit/ip-throttle.guard';
import { loggerParams } from './shared/web/request-context';
import { toFieldErrors } from './shared/web/validation.pipe';

/** Coverage review 2026-12-19, round 3: fallbacks of small functions (R§9, R§10, R§11, R§12). */
describe('fallback branches', () => {
  it('config: loadConfig() without arguments reads process.env', () => {
    const before = process.env.PORT;
    process.env.PORT = '4321';
    try {
      expect(loadConfig().port).toBe(4321);
    } finally {
      if (before === undefined) delete process.env.PORT;
      else process.env.PORT = before;
    }
  });

  it('profiles: an unknown profile name → factor 1 (the default table)', () => {
    expect(limitsFor('nope' as never)).toEqual(limitsFor('default'));
  });

  it('envelope: JSON without numeric e/floor → null', () => {
    expect(parseEnvelope('{"e":"1","floor":0}')).toBeNull();
    expect(parseEnvelope('{"e":1,"floor":0,"v":2}')).toEqual({ e: 1, floor: 0, v: 2 });
  });

  it('logger: genReqId uses the server request id, "" when none was set', () => {
    const gen = (loggerParams('info').pinoHttp as { genReqId: (r: IncomingMessage) => string }).genReqId;
    expect(gen({ requestId: 'r-1' } as never)).toBe('r-1');
    expect(gen({} as IncomingMessage)).toBe('');
  });

  it('validation: isEnum without constraints → oneOf with no values; a constraint found by type', () => {
    expect(toFieldErrors([{ property: 'c', constraints: { isEnum: 'x' } }])).toEqual([{ field: 'c', rule: 'oneOf', params: { values: [] } }]);
    class Target {}
    // A target with no class-validator metadata: the lookup runs and falls back to no params.
    expect(toFieldErrors([{ property: 'p', target: new Target(), constraints: { maxLength: 'x' } }])).toEqual([
      { field: 'p', rule: 'maxLength', params: { max: undefined } },
    ]);
  });

  it('ip: a request without req.ip is limited (and logged in) as "unknown"', async () => {
    const keys: string[] = [];
    const store = { hit: async (key: string) => (keys.push(key), { count: 1, resetMs: 1000 }) };
    const guard = new IpThrottleGuard(store, limitsFor('default'), { getAllAndOverride: () => undefined } as unknown as Reflector);
    const res = { setHeader: () => undefined };
    const ctx = {
      switchToHttp: () => ({ getRequest: () => ({}), getResponse: () => res }),
      getHandler: () => undefined,
      getClass: () => undefined,
    } as unknown as ExecutionContext;
    expect(await guard.canActivate(ctx)).toBe(true);
    expect(keys).toEqual(['ip:ipAny:unknown']);

    const login = { execute: jest.fn(async () => ({})) };
    await new AuthController({} as never, login as never).login({ email: 'a@b.c', password: 'p' } as never, {} as never);
    expect(login.execute).toHaveBeenCalledWith({ email: 'a@b.c', password: 'p', ip: 'unknown' });
  });

  it('reads: an organizer or registrant without a user row → name ""', async () => {
    const event = Object.assign(new EventEntity(), {
      id: 'e1',
      title: 'T',
      startsAt: new Date('2027-01-01T00:00:00Z'),
      capacity: 5,
      confirmedCount: 1,
      waitlistCount: 1,
      status: 'SCHEDULED',
      createdBy: 'gone',
      version: 1,
    });
    const em = {
      findOne: async (entity: unknown) => (entity === EventEntity ? event : null),
      find: async (_e: unknown, where: { status?: string; id?: unknown }) =>
        where.id
          ? []
          : where.status === 'CONFIRMED'
            ? [{ id: 'r1', userId: 'gone', confirmedAt: new Date('2026-12-01T00:00:00Z') }]
            : [{ userId: 'gone', seq: 1 }],
    } as unknown as EntityManager;
    const scope = attachEm({ kind: 'read' } as never, em);
    const reads = new PgEventReads();
    expect((await reads.summary(scope, 'e1'))?.organizerName).toBe('');
    expect((await reads.attendees(scope, 'e1', undefined, 10))[0].name).toBe('');
    expect((await reads.waitlist(scope, 'e1', undefined, 10))[0].name).toBe('');
  });
});
