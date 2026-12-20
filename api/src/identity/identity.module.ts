import { Module } from '@nestjs/common';
import Redis from 'ioredis';
import { AppConfig } from '../config';
import { CachePort } from '../shared/application/cache';
import { IdGenerator } from '../shared/application/id-generator';
import { OutboxWriter } from '../shared/application/outbox';
import { UnitOfWork } from '../shared/application/unit-of-work';
import { TOKENS } from '../shared/tokens';
import { AuthCache } from './application/auth-cache';
import { ChangePasswordUseCase } from './application/change-password.use-case';
import { GetMeUseCase } from './application/get-me.use-case';
import { LoginThrottle } from './application/login-throttle';
import { LoginUseCase } from './application/login.use-case';
import { LogoutAllUseCase } from './application/logout-all.use-case';
import { PasswordHasher } from './application/password-hasher';
import { RegisterUseCase } from './application/register.use-case';
import { TokenIssuer } from './application/token-issuer';
import { UpdatePreferencesUseCase } from './application/update-preferences.use-case';
import { UserRepository } from './application/user.repository';
import { RedisAuthCache } from './infrastructure/auth-cache';
import { BcryptHasher } from './infrastructure/bcrypt-hasher';
import { JwtIssuer } from './infrastructure/jwt-issuer';
import { PgUserRepository } from './infrastructure/pg-user.repository';
import { RedisLoginThrottle } from './infrastructure/redis-login-throttle';
import { AuthController } from './web/auth.controller';
import { MeController } from './web/me.controller';

const USERS = Symbol('UserRepository');
const THROTTLE = Symbol('LoginThrottle');
const AUTH_CACHE = Symbol('AuthCache');
const DUMMY_HASH = Symbol('DummyHash');

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** US1 wiring (T049): ports → adapters, use cases → controllers. Shared ports come from the global AppModule. */
@Module({
  controllers: [AuthController, MeController],
  providers: [
    { provide: USERS, useClass: PgUserRepository },
    { provide: TOKENS.passwordHasher, useFactory: () => new BcryptHasher() },
    { provide: DUMMY_HASH, useFactory: (h: BcryptHasher) => h.dummyHash(), inject: [TOKENS.passwordHasher] },
    { provide: TOKENS.tokenIssuer, useFactory: (c: AppConfig) => new JwtIssuer(c.jwtSecret), inject: [TOKENS.config] },
    { provide: THROTTLE, useFactory: (r: Redis) => new RedisLoginThrottle(r), inject: [TOKENS.redis] },
    { provide: AUTH_CACHE, useFactory: (c: CachePort) => new RedisAuthCache(c), inject: [TOKENS.cache] },
    {
      provide: RegisterUseCase,
      useFactory: (uow: UnitOfWork, users: UserRepository, h: PasswordHasher, t: TokenIssuer, ids: IdGenerator) =>
        new RegisterUseCase(uow, users, h, t, ids),
      inject: [TOKENS.uow, USERS, TOKENS.passwordHasher, TOKENS.tokenIssuer, TOKENS.ids],
    },
    {
      provide: LoginUseCase,
      useFactory: (uow: UnitOfWork, users: UserRepository, h: PasswordHasher, t: TokenIssuer, th: LoginThrottle, dummy: string) =>
        new LoginUseCase(uow, users, h, t, th, { dummyHash: dummy, delay: sleep }),
      inject: [TOKENS.uow, USERS, TOKENS.passwordHasher, TOKENS.tokenIssuer, THROTTLE, DUMMY_HASH],
    },
    {
      provide: ChangePasswordUseCase,
      useFactory: (
        uow: UnitOfWork,
        users: UserRepository,
        h: PasswordHasher,
        t: TokenIssuer,
        th: LoginThrottle,
        o: OutboxWriter,
        a: AuthCache,
      ) => new ChangePasswordUseCase(uow, users, h, t, th, o, a),
      inject: [TOKENS.uow, USERS, TOKENS.passwordHasher, TOKENS.tokenIssuer, THROTTLE, TOKENS.outbox, AUTH_CACHE],
    },
    {
      provide: LogoutAllUseCase,
      useFactory: (uow: UnitOfWork, users: UserRepository, o: OutboxWriter, a: AuthCache) => new LogoutAllUseCase(uow, users, o, a),
      inject: [TOKENS.uow, USERS, TOKENS.outbox, AUTH_CACHE],
    },
    {
      provide: GetMeUseCase,
      useFactory: (uow: UnitOfWork, users: UserRepository) => new GetMeUseCase(uow, users),
      inject: [TOKENS.uow, USERS],
    },
    {
      provide: UpdatePreferencesUseCase,
      useFactory: (uow: UnitOfWork, users: UserRepository) => new UpdatePreferencesUseCase(uow, users),
      inject: [TOKENS.uow, USERS],
    },
  ],
})
export class IdentityModule {}
