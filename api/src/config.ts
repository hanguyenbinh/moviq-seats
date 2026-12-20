import { RATE_LIMIT_PROFILES, RateLimitProfile } from './shared/web/rate-limit/profiles';

export type { RateLimitProfile };

export interface AppConfig {
  nodeEnv: string;
  port: number;
  databaseUrl: string;
  redisUrl: string;
  jwtSecret: string;
  idempotencyHmacSecret: string;
  rateLimitProfile: RateLimitProfile;
  lockTimeoutMs: number;
  statementTimeoutMs: number;
  idempotencyLeaseMs: number;
  idempotencyHeartbeatMs: number;
  admissionWaitMs: number;
  admissionHolders: number;
  writePoolSize: number;
  readPoolSize: number;
  acquireTimeoutMs: number;
  relayPollMs: number;
  relayLeaseMs: number;
  schedulerTickMs: number;
  sweeperIntervalMs: number;
  exportDeadlineMs: number;
}

const int = (v: string | undefined, d: number): number => (v === undefined || v === '' ? d : Number.parseInt(v, 10));

/** Reads the environment (names as in .env.example). */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<AppConfig> = {}): AppConfig {
  const base: AppConfig = {
    nodeEnv: env.NODE_ENV ?? 'development',
    port: int(env.PORT, 3000),
    databaseUrl: env.DATABASE_URL ?? '',
    redisUrl: env.REDIS_URL ?? '',
    jwtSecret: env.JWT_SECRET ?? '',
    idempotencyHmacSecret: env.IDEMPOTENCY_HMAC_SECRET ?? '',
    rateLimitProfile: (env.RATE_LIMIT_PROFILE as RateLimitProfile) || 'default',
    lockTimeoutMs: int(env.LOCK_TIMEOUT_MS, 5000),
    statementTimeoutMs: int(env.STATEMENT_TIMEOUT_MS, 15000),
    idempotencyLeaseMs: int(env.IDEMPOTENCY_LEASE_MS, 60000),
    idempotencyHeartbeatMs: int(env.IDEMPOTENCY_HEARTBEAT_MS, 10000),
    admissionWaitMs: int(env.ADMISSION_WAIT_MS, 10000),
    admissionHolders: 8,
    writePoolSize: 20,
    readPoolSize: 10,
    acquireTimeoutMs: 10000,
    relayPollMs: int(env.RELAY_POLL_MS, 250),
    relayLeaseMs: int(env.RELAY_LEASE_MS, 60000),
    schedulerTickMs: int(env.SCHEDULER_TICK_MS, 1000),
    sweeperIntervalMs: int(env.SWEEPER_INTERVAL_MS, 10000),
    exportDeadlineMs: int(env.EXPORT_DEADLINE_MS, 120000),
  };
  return { ...base, ...overrides };
}

/** Refuses to boot with weak secrets (R§10; T038). */
export function assertConfig(config: AppConfig): void {
  const problems: string[] = [];
  if (config.jwtSecret.length < 32) problems.push('JWT_SECRET must be at least 32 characters');
  if (!config.idempotencyHmacSecret) problems.push('IDEMPOTENCY_HMAC_SECRET is required');
  if (!config.databaseUrl) problems.push('DATABASE_URL is required');
  if (!config.redisUrl) problems.push('REDIS_URL is required');
  for (const [name, value] of Object.entries(config)) {
    if (typeof value === 'number' && Number.isNaN(value)) problems.push(`${name} must be a number`);
  }
  if (!RATE_LIMIT_PROFILES.includes(config.rateLimitProfile)) {
    problems.push(`RATE_LIMIT_PROFILE must be one of ${RATE_LIMIT_PROFILES.join(', ')}`);
  }
  if (config.nodeEnv === 'production') {
    if (['test', 'e2e', 'load', 'stress'].includes(config.rateLimitProfile)) {
      problems.push(`RATE_LIMIT_PROFILE ${config.rateLimitProfile} is not allowed in production`);
    }
    if (config.jwtSecret.startsWith('change-me')) problems.push('JWT_SECRET must not start with change-me in production');
    if (config.idempotencyHmacSecret.startsWith('change-me')) {
      problems.push('IDEMPOTENCY_HMAC_SECRET must not start with change-me in production');
    }
    if (config.jwtSecret === config.idempotencyHmacSecret) {
      problems.push('JWT_SECRET and IDEMPOTENCY_HMAC_SECRET must differ in production');
    }
  }
  if (problems.length > 0) throw new Error(`Invalid configuration: ${problems.join('; ')}`);
}
