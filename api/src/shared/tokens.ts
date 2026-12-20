/** Nest injection tokens for ports (application code stays free of Nest; module files wire adapters). */
export const TOKENS = {
  config: Symbol('AppConfig'),
  uow: Symbol('UnitOfWork'),
  dbStats: Symbol('DbStats'),
  redis: Symbol('Redis'),
  cache: Symbol('Cache'),
  clock: Symbol('Clock'),
  ids: Symbol('IdGenerator'),
  hooks: Symbol('Hooks'),
  hooksController: Symbol('HooksController'),
  outbox: Symbol('OutboxWriter'),
  outboxOps: Symbol('OutboxOps'),
  consumers: Symbol('Consumers'),
  extraSubscriptions: Symbol('ExtraSubscriptions'),
  jobs: Symbol('Jobs'),
  authenticator: Symbol('Authenticator'),
  commandRunner: Symbol('CommandRunner'),
  admission: Symbol('EventAdmission'),
  passwordHasher: Symbol('PasswordHasher'),
  tokenIssuer: Symbol('TokenIssuer'),
} as const;

export interface DbStats {
  deadlockRetries: number;
}
