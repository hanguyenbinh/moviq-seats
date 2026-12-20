/** Connection settings of docker-compose.test.yml (db 5433, redis 6380). */
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://seats:seats@localhost:5433/seats_test';
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6380';
export const TEST_JWT_SECRET = 'test-jwt-secret-0123456789abcdef-0123456789';
export const TEST_HMAC_SECRET = 'test-hmac-secret-0123456789abcdef-0123456789';
