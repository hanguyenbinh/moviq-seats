import { assertConfig, loadConfig } from './config';

const good = {
  JWT_SECRET: 'x'.repeat(32),
  IDEMPOTENCY_HMAC_SECRET: 'h',
  DATABASE_URL: 'postgres://db',
  REDIS_URL: 'redis://r',
};

/** Coverage review 2026-12-19: environment reading and the boot guard (R§10; T038). */
describe('loadConfig', () => {
  it('happy: an empty environment → the documented defaults', () => {
    const c = loadConfig({});
    expect(c).toMatchObject({
      nodeEnv: 'development',
      port: 3000,
      databaseUrl: '',
      rateLimitProfile: 'default',
      lockTimeoutMs: 5000,
      statementTimeoutMs: 15000,
      idempotencyLeaseMs: 60000,
      idempotencyHeartbeatMs: 10000,
      admissionWaitMs: 10000,
      relayPollMs: 250,
      relayLeaseMs: 60000,
      schedulerTickMs: 1000,
      sweeperIntervalMs: 10000,
      exportDeadlineMs: 120000,
      writePoolSize: 20,
      readPoolSize: 10,
    });
  });

  it('happy: values from the environment; an empty string keeps the default', () => {
    const c = loadConfig({
      ...good,
      NODE_ENV: 'test',
      PORT: '8081',
      RATE_LIMIT_PROFILE: 'test',
      LOCK_TIMEOUT_MS: '',
      STATEMENT_TIMEOUT_MS: '900',
      IDEMPOTENCY_LEASE_MS: '1000',
      IDEMPOTENCY_HEARTBEAT_MS: '100',
      ADMISSION_WAIT_MS: '50',
      RELAY_POLL_MS: '10',
      RELAY_LEASE_MS: '500',
      SCHEDULER_TICK_MS: '20',
      SWEEPER_INTERVAL_MS: '30',
      EXPORT_DEADLINE_MS: '40',
    });
    expect(c).toMatchObject({
      nodeEnv: 'test',
      port: 8081,
      jwtSecret: good.JWT_SECRET,
      redisUrl: 'redis://r',
      rateLimitProfile: 'test',
      lockTimeoutMs: 5000,
      statementTimeoutMs: 900,
      idempotencyLeaseMs: 1000,
      idempotencyHeartbeatMs: 100,
      admissionWaitMs: 50,
      relayPollMs: 10,
      relayLeaseMs: 500,
      schedulerTickMs: 20,
      sweeperIntervalMs: 30,
      exportDeadlineMs: 40,
    });
  });

  it('edge: overrides win over the environment', () => {
    expect(loadConfig({ PORT: '1' }, { port: 2 }).port).toBe(2);
  });
});

describe('assertConfig', () => {
  it('happy: strong secrets and both URLs → no throw', () => {
    expect(() => assertConfig(loadConfig(good))).not.toThrow();
  });

  it('negative: every problem listed in one error', () => {
    expect(() => assertConfig(loadConfig({ JWT_SECRET: 'short' }))).toThrow(
      'Invalid configuration: JWT_SECRET must be at least 32 characters; IDEMPOTENCY_HMAC_SECRET is required; DATABASE_URL is required; REDIS_URL is required',
    );
  });

  it('edge: a 31-character JWT secret is refused, 32 accepted', () => {
    expect(() => assertConfig(loadConfig({ ...good, JWT_SECRET: 'x'.repeat(31) }))).toThrow(/JWT_SECRET/);
  });
});

/** Review B5: boot guard hardening (R§10; T038). */
describe('assertConfig hardening', () => {
  const prod = {
    ...good,
    NODE_ENV: 'production',
    JWT_SECRET: 'j'.repeat(40),
    IDEMPOTENCY_HMAC_SECRET: 'h'.repeat(40),
  };

  it('negative: a non-numeric integer variable → NaN refused, the variable named', () => {
    expect(() => assertConfig(loadConfig({ ...good, LOCK_TIMEOUT_MS: 'abc' }))).toThrow(/lockTimeoutMs must be a number/);
    expect(() => assertConfig(loadConfig({ ...good, PORT: 'x' }))).toThrow(/port must be a number/);
  });

  it('negative: an unknown RATE_LIMIT_PROFILE is refused in any environment', () => {
    expect(() => assertConfig(loadConfig({ ...good, RATE_LIMIT_PROFILE: 'fast' }))).toThrow(/RATE_LIMIT_PROFILE/);
  });

  it('happy: every known profile is accepted outside production', () => {
    for (const p of ['default', 'test', 'e2e', 'load', 'limits']) {
      expect(() => assertConfig(loadConfig({ ...good, NODE_ENV: 'demo', RATE_LIMIT_PROFILE: p }))).not.toThrow();
    }
  });

  it('happy: the stress profile (L10) is accepted outside production', () => {
    expect(() => assertConfig(loadConfig({ ...good, NODE_ENV: 'load', RATE_LIMIT_PROFILE: 'stress' }))).not.toThrow();
  });

  it('negative: production refuses the stress profile', () => {
    expect(() => assertConfig(loadConfig({ ...prod, RATE_LIMIT_PROFILE: 'stress' }))).toThrow(/RATE_LIMIT_PROFILE stress/);
  });

  it('negative: production refuses the test, e2e and load profiles; default and limits pass', () => {
    for (const p of ['test', 'e2e', 'load']) {
      expect(() => assertConfig(loadConfig({ ...prod, RATE_LIMIT_PROFILE: p }))).toThrow(/RATE_LIMIT_PROFILE/);
    }
    for (const p of ['default', 'limits']) {
      expect(() => assertConfig(loadConfig({ ...prod, RATE_LIMIT_PROFILE: p }))).not.toThrow();
    }
  });

  it('negative: production refuses a secret that starts with change-me', () => {
    const weakJwt = 'change-me-' + 'j'.repeat(30);
    expect(() => assertConfig(loadConfig({ ...prod, JWT_SECRET: weakJwt }))).toThrow(/JWT_SECRET.*change-me/);
    expect(() => assertConfig(loadConfig({ ...prod, IDEMPOTENCY_HMAC_SECRET: 'change-me-hmac' }))).toThrow(
      /IDEMPOTENCY_HMAC_SECRET.*change-me/,
    );
  });

  it('negative: production refuses JWT_SECRET equal to IDEMPOTENCY_HMAC_SECRET', () => {
    const same = 's'.repeat(40);
    expect(() => assertConfig(loadConfig({ ...prod, JWT_SECRET: same, IDEMPOTENCY_HMAC_SECRET: same }))).toThrow(
      /must differ/,
    );
  });

  it('happy: production with distinct strong secrets and the default profile → no throw', () => {
    expect(() => assertConfig(loadConfig(prod))).not.toThrow();
  });

  it('edge: demo, test, e2e and load keep today\'s behaviour (change-me secrets, same secret, test profiles)', () => {
    const same = 'change-me-' + 's'.repeat(30);
    for (const nodeEnv of ['demo', 'test', 'e2e', 'load']) {
      expect(() =>
        assertConfig(
          loadConfig({ ...good, NODE_ENV: nodeEnv, JWT_SECRET: same, IDEMPOTENCY_HMAC_SECRET: same, RATE_LIMIT_PROFILE: 'load' }),
        ),
      ).not.toThrow();
    }
  });
});
