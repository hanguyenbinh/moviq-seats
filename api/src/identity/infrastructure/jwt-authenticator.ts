import { JwtService } from '@nestjs/jwt';
import { isUUID } from 'class-validator';
import { AuthenticatorPort, AuthUser } from '../../shared/application/authenticator';
import { CachePort } from '../../shared/application/cache';
import { UnitOfWork } from '../../shared/application/unit-of-work';
import { DomainError } from '../../shared/domain/domain-error';
import { emOf } from '../../shared/infrastructure/db/em-of';
import { UserEntity } from './persistence/user.entity';

interface AuthState {
  status: UserEntity['status'];
  role: UserEntity['role'];
  tokenVersion: number;
  mustChangePassword: boolean;
}

interface Claims {
  sub?: unknown;
  role?: unknown;
  tv?: unknown;
}

const AUTH_TTL_MS = 60000;
const unauthenticated = () => new DomainError('UNAUTHENTICATED');

/**
 * Bearer JWT (HS256, claims sub, role, tv; R§10) → user. Auth state from `user:{id}:auth` (never served stale, R§9);
 * a token `tv` above the cached tokenVersion re-reads the DB before deciding (R§3 step 3).
 */
export class JwtAuthenticator implements AuthenticatorPort {
  private readonly jwt: JwtService;

  constructor(
    secret: string,
    private readonly cache: CachePort,
    private readonly uow: UnitOfWork,
  ) {
    this.jwt = new JwtService({ secret, verifyOptions: { algorithms: ['HS256'] } });
  }

  async authenticate(headers: Record<string, string | string[] | undefined>): Promise<AuthUser | null> {
    const header = headers.authorization;
    if (header === undefined) return null;
    const m = typeof header === 'string' ? /^Bearer\s+(\S+)$/i.exec(header) : null;
    if (!m) throw unauthenticated();
    let claims: Claims;
    try {
      claims = await this.jwt.verifyAsync<Claims & object>(m[1]);
    } catch {
      throw unauthenticated();
    }
    const { sub, tv } = claims;
    if (typeof sub !== 'string' || !isUUID(sub) || typeof tv !== 'number') throw unauthenticated();
    const load = () => this.load(sub);
    let state = (await this.cache.getOrLoad(`user:${sub}:auth`, AUTH_TTL_MS, load))?.data;
    if (state && tv > state.tokenVersion) state = (await load())?.data;
    if (!state || state.status !== 'ACTIVE' || state.tokenVersion !== tv) throw unauthenticated();
    return { id: sub, role: state.role, tokenVersion: state.tokenVersion, mustChangePassword: state.mustChangePassword };
  }

  private async load(id: string): Promise<{ v: number; data: AuthState } | null> {
    const u = await emOf(this.uow.read()).findOne(UserEntity, id);
    if (!u) return null;
    return {
      v: u.version,
      data: { status: u.status, role: u.role, tokenVersion: u.tokenVersion, mustChangePassword: u.mustChangePassword },
    };
  }
}
