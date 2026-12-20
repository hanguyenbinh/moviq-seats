import * as jwt from 'jsonwebtoken';
import { Injectable } from '@nestjs/common';
import { UserEntity } from '../../src/identity/infrastructure/persistence/user.entity';
import { AuthenticatorPort, AuthUser } from '../../src/shared/application/authenticator';
import { DomainError } from '../../src/shared/domain/domain-error';
import { testEm } from './db';
import { TEST_JWT_SECRET } from './env';

/** Test AuthenticatorPort: header `x-test-user: <user id>`; status, role and tv read through the ORM (T010). */
@Injectable()
export class HeaderAuthenticator implements AuthenticatorPort {
  async authenticate(headers: Record<string, string | string[] | undefined>): Promise<AuthUser | null> {
    const raw = headers['x-test-user'];
    const id = Array.isArray(raw) ? raw[0] : raw;
    if (!id) return null;
    const u = await (await testEm()).findOne(UserEntity, id);
    if (!u || u.status !== 'ACTIVE') throw new DomainError('UNAUTHENTICATED');
    return { id: u.id, role: u.role, tokenVersion: u.tokenVersion, mustChangePassword: u.mustChangePassword };
  }
}

/** HS256 JWT signed with the test secret (claims sub, role, tv; R§10). `expiresInSec` < 0 makes it expired. */
export function signToken(user: { id: string; role: 'USER' | 'ADMIN'; tokenVersion: number }, expiresInSec = 3600): string {
  const now = Math.floor(Date.now() / 1000);
  return jwt.sign({ sub: user.id, role: user.role, tv: user.tokenVersion, iat: now, exp: now + expiresInSec }, TEST_JWT_SECRET, {
    algorithm: 'HS256',
  });
}
