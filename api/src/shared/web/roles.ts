import { CanActivate, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { DomainError } from '../domain/domain-error';
import { SeatsRequestFields } from './request';

export const ADMIN_ONLY = 'seats:adminOnly';

/** `/admin/*` routes: ADMIN role required (R§3 step 6). */
export const AdminOnly = () => SetMetadata(ADMIN_ONLY, true);

@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const admin = this.reflector.getAllAndOverride<boolean | undefined>(ADMIN_ONLY, [ctx.getHandler(), ctx.getClass()]);
    if (!admin) return true;
    const req = ctx.switchToHttp().getRequest<Request & SeatsRequestFields>();
    if (!req.user) throw new DomainError('UNAUTHENTICATED');
    if (req.user.role !== 'ADMIN') throw new DomainError('FORBIDDEN');
    return true;
  }
}
