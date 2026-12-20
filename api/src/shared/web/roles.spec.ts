import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DomainError } from '../domain/domain-error';
import { AdminGuard, AdminOnly, ADMIN_ONLY } from './roles';

const ctx = (user?: { role: string }): ExecutionContext =>
  ({
    getHandler: () => function handler() {},
    getClass: () => class Controller {},
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  }) as unknown as ExecutionContext;

const guard = (admin: boolean | undefined) => {
  const reflector = { getAllAndOverride: () => admin } as unknown as Reflector;
  return new AdminGuard(reflector);
};

/** Coverage review 2026-12-19: `/admin/*` needs the ADMIN role (R§3 step 6). */
describe('AdminGuard', () => {
  it('happy: a route without @AdminOnly is open', () => {
    expect(guard(undefined).canActivate(ctx())).toBe(true);
  });

  it('happy: an admin passes', () => {
    expect(guard(true).canActivate(ctx({ role: 'ADMIN' }))).toBe(true);
  });

  it('negative: no user → UNAUTHENTICATED; a USER → FORBIDDEN', () => {
    expect(() => guard(true).canActivate(ctx())).toThrow(new DomainError('UNAUTHENTICATED'));
    expect(() => guard(true).canActivate(ctx({ role: 'USER' }))).toThrow(new DomainError('FORBIDDEN'));
  });

  it('happy: @AdminOnly() sets the metadata the guard reads', () => {
    class C {
      @AdminOnly() m() {}
    }
    expect(Reflect.getMetadata(ADMIN_ONLY, C.prototype.m)).toBe(true);
  });
});
