import { ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of, throwError } from 'rxjs';
import { DomainError } from '../domain/domain-error';
import { FAULT_KEY_PREFIX, FaultInterceptor, TestFaultsController } from './test-faults';

/** In-memory stand-in for the two Redis calls the fault switch uses. `eval` mirrors the Lua script of test-faults.ts. */
function fakeRedis() {
  const store = new Map<string, number>();
  return {
    store,
    set: jest.fn(async (key: string, value: string) => {
      store.set(key, Number(value));
      return 'OK';
    }),
    eval: jest.fn(async (_script: string, _n: number, key: string) => {
      const v = store.get(key);
      if (v === undefined || v <= 0) return 0;
      store.set(key, v - 1);
      return 1;
    }),
  };
}

const ctx = (method: string, path: string, destroy: jest.Mock) =>
  ({
    getHandler: () => ({ name: 'handler' }),
    switchToHttp: () => ({
      getRequest: () => ({ method, route: { path }, res: { socket: { destroy } } }),
      getResponse: () => ({ socket: { destroy } }),
    }),
  }) as unknown as ExecutionContext;

describe('TestFaultsController (T011, e2e only)', () => {
  it('happy: arms a known route with a count under seats:v1:fault:{route}', async () => {
    const redis = fakeRedis();
    expect(await new TestFaultsController(redis as never).arm({ route: 'signup', times: 2 })).toEqual({ armed: 'signup', times: 2 });
    expect(redis.store.get(`${FAULT_KEY_PREFIX}signup`)).toBe(2);
    expect(FAULT_KEY_PREFIX).toBe('seats:v1:fault:');
  });

  it.each([
    [{ route: 'nope', times: 1 }],
    [{ route: 'signup', times: 0 }],
    [{ route: 'signup', times: 1.5 }],
    [{ route: 'signup', times: 101 }],
    [{ route: 'signup' }],
    [null],
  ])('validation: %j → VALIDATION_FAILED, nothing stored', async (body) => {
    const redis = fakeRedis();
    await expect(new TestFaultsController(redis as never).arm(body as never)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    expect(redis.set).not.toHaveBeenCalled();
  });
});

describe('FaultInterceptor', () => {
  const signupPath = '/events/:id/registrations';

  it('happy: armed route, handler succeeded → the socket is destroyed once, then the counter is spent', async () => {
    const redis = fakeRedis();
    redis.store.set(`${FAULT_KEY_PREFIX}signup`, 1);
    const destroy = jest.fn();
    const i = new FaultInterceptor(redis as never);
    await lastValueFrom(i.intercept(ctx('POST', signupPath, destroy), { handle: () => of('ok') }));
    expect(destroy).toHaveBeenCalledTimes(1);
    await lastValueFrom(i.intercept(ctx('POST', signupPath, destroy), { handle: () => of('ok') }));
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('negative: not armed, or another route / method → the response is untouched', async () => {
    const redis = fakeRedis();
    const destroy = jest.fn();
    const i = new FaultInterceptor(redis as never);
    await lastValueFrom(i.intercept(ctx('POST', signupPath, destroy), { handle: () => of('ok') }));
    redis.eval.mockClear();
    redis.store.set(`${FAULT_KEY_PREFIX}signup`, 1);
    await lastValueFrom(i.intercept(ctx('GET', signupPath, destroy), { handle: () => of('ok') }));
    await lastValueFrom(i.intercept(ctx('POST', '/events', destroy), { handle: () => of('ok') }));
    expect(destroy).not.toHaveBeenCalled();
    expect(redis.eval).not.toHaveBeenCalled();
  });

  it('edge: a handler that fails (nothing committed) neither destroys the socket nor spends the counter', async () => {
    const redis = fakeRedis();
    redis.store.set(`${FAULT_KEY_PREFIX}signup`, 1);
    const destroy = jest.fn();
    const err = new DomainError('NOT_FOUND');
    await expect(
      lastValueFrom(new FaultInterceptor(redis as never).intercept(ctx('POST', signupPath, destroy), { handle: () => throwError(() => err) })),
    ).rejects.toBe(err);
    expect(destroy).not.toHaveBeenCalled();
    expect(redis.store.get(`${FAULT_KEY_PREFIX}signup`)).toBe(1);
  });

  it('edge: Redis down → the response goes out normally', async () => {
    const destroy = jest.fn();
    const redis = { eval: jest.fn(async () => { throw new Error('down'); }) };
    await expect(
      lastValueFrom(new FaultInterceptor(redis as never).intercept(ctx('POST', signupPath, destroy), { handle: () => of('ok') })),
    ).resolves.toBe('ok');
    expect(destroy).not.toHaveBeenCalled();
  });
});
