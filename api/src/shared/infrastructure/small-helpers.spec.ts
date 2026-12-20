import { ArgumentsHost, HttpException } from '@nestjs/common';
import Redis from 'ioredis';
import { DomainError } from '../domain/domain-error';
import { ExportSlot } from '../web/rate-limit/export-slot';
import { HttpErrorFilter, toDomainError } from '../web/error.filter';
import { emOf } from './db/em-of';
import { EventAdmission } from './event-admission';
import { scrubError } from './outbox/scrub';
import { RedisRateStore } from './rate-limit/redis-store';
import { createHooks } from './test-hooks';

/** Coverage review 2026-12-19: small infrastructure helpers (R§3, R§4, R§7, R§11). */
describe('scrubError (R§7 last_error)', () => {
  it('happy: an Error → "Name: message" with emails and tokens redacted', () => {
    expect(scrubError(new TypeError('lan@example.com sent Bearer abc.def'))).toBe('TypeError: <redacted> sent Bearer <redacted>');
  });

  it('edge: a non-Error value is stringified; the text is cut at 500 characters', () => {
    expect(scrubError(42)).toBe('42');
    expect(scrubError('x'.repeat(600))).toHaveLength(500);
  });
});

describe('emOf', () => {
  it('negative: a scope without an EntityManager → programming error', () => {
    expect(() => emOf({ kind: 'read' } as never)).toThrow('emOf: scope has no EntityManager');
  });
});

describe('ExportSlot (R§11: 1 export per instance)', () => {
  it('happy/negative: busy → RATE_LIMITED retryAfter 30; releasing twice frees the slot once', () => {
    const slot = new ExportSlot();
    const release = slot.acquire();
    expect(() => slot.acquire()).toThrow(new DomainError('RATE_LIMITED', { retryAfter: 30 }));
    release();
    release();
    const again = slot.acquire();
    expect(() => slot.acquire()).toThrow(DomainError);
    again();
  });
});

describe('EventAdmission (R§3 8b)', () => {
  it('edge: a double release frees one slot only', async () => {
    const a = new EventAdmission(1, 50);
    const r1 = await a.acquire('e1');
    r1();
    r1();
    const r2 = await a.acquire('e1');
    await expect(a.acquire('e1')).rejects.toEqual(new DomainError('BUSY_RETRY'));
    r2();
  });
});

describe('RedisRateStore (fails open)', () => {
  const store = (evalFn: () => Promise<unknown>) => new RedisRateStore({ eval: evalFn } as unknown as Redis);

  it('happy: count and PTTL from the script', async () => {
    expect(await store(async () => [3, 4000]).hit('k', 60_000)).toEqual({ count: 3, resetMs: 4000 });
  });

  it('edge: no TTL on the key → reset after the whole window', async () => {
    expect(await store(async () => [1, -1]).hit('k', 60_000)).toEqual({ count: 1, resetMs: 60_000 });
  });

  it('negative: Redis error → null (the limiter lets the request through)', async () => {
    expect(
      await store(async () => {
        throw new Error('down');
      }).hit('k', 60_000),
    ).toBeNull();
  });
});

describe('createHooks', () => {
  it('happy: disabled hooks never pause or fail', async () => {
    const h = createHooks(false);
    h.failOnce('beforeCommit', new Error('x'));
    h.pause('beforeCommit');
    await expect(h.point('beforeCommit')).resolves.toBeUndefined();
  });

  it('happy: enabled hooks throw a planned failure once, then pass', async () => {
    const h = createHooks(true);
    h.failOnce('beforeCommit', new Error('planned'));
    await expect(h.point('beforeCommit')).rejects.toThrow('planned');
    await expect(h.point('beforeCommit')).resolves.toBeUndefined();
  });
});

describe('HttpErrorFilter', () => {
  it('edge: an HttpException with an unmapped status → INTERNAL', () => {
    expect(toDomainError(new HttpException('teapot', 418)).code).toBe('INTERNAL');
    expect(toDomainError(new HttpException('nf', 404)).code).toBe('NOT_FOUND');
  });

  it('edge: headers already sent → nothing more is written', () => {
    const res = { headersSent: true, status: jest.fn(), setHeader: jest.fn(), json: jest.fn() };
    const host = { switchToHttp: () => ({ getRequest: () => ({ requestId: 'r' }), getResponse: () => res }) } as unknown as ArgumentsHost;
    new HttpErrorFilter().catch(new DomainError('NOT_FOUND'), host);
    expect(res.status).not.toHaveBeenCalled();
  });
});
