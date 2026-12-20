import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AuthenticatorPort } from '../application/authenticator';
import { DomainError } from '../domain/domain-error';
import { TOKENS } from '../tokens';
import { ALLOW_WHILE_PASSWORD_CHANGE, PUBLIC_ROUTE } from './decorators';
import { SeatsRequestFields } from './request';

const flag = (reflector: Reflector, key: string, ctx: ExecutionContext): boolean =>
  reflector.getAllAndOverride<boolean | undefined>(key, [ctx.getHandler(), ctx.getClass()]) === true;

/**
 * R§3 step 3: verifies the credential; optional on `@Public()` routes, but a sent bad token is still 401 there —
 * except under `/api/auth/*`, which ignores Authorization.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    @Inject(TOKENS.authenticator) private readonly authenticator: AuthenticatorPort,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request & SeatsRequestFields>();
    if (req.path.startsWith('/api/auth/')) return true;
    const user = await this.authenticator.authenticate(req.headers);
    if (user) req.user = user;
    else if (!flag(this.reflector, PUBLIC_ROUTE, ctx)) throw new DomainError('UNAUTHENTICATED');
    return true;
  }
}

/** R§3 step 4: authenticated routes only; 403 PASSWORD_CHANGE_REQUIRED unless the route allows it. */
@Injectable()
export class MustChangePasswordGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request & SeatsRequestFields>();
    if (!req.user?.mustChangePassword) return true;
    if (flag(this.reflector, PUBLIC_ROUTE, ctx) || flag(this.reflector, ALLOW_WHILE_PASSWORD_CHANGE, ctx)) return true;
    throw new DomainError('PASSWORD_CHANGE_REQUIRED');
  }
}
