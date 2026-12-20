import { JwtService } from '@nestjs/jwt';
import { createHash } from 'node:crypto';
import { assertConfig } from '../../src/config';
import { signToken } from '../support/auth';
import { createTestApp, TestApp } from '../support/create-test-app';
import { resetDb } from '../support/db';
import { insertUser } from '../support/factories';
import { flush, testRedis } from '../support/redis';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** T044: register, login, me, password change, log out everywhere (US1; R§3, R§9, R§10) with real JWTs. */
describe('auth + me (US1)', () => {
  let t: TestApp;
  let ipSeq = 0;
  const freshIp = () => `10.8.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`;

  beforeAll(async () => {
    t = await createTestApp({ auth: 'jwt', relay: false, scheduler: false });
  });
  afterAll(async () => t?.close());
  beforeEach(async () => {
    await resetDb();
    await flush();
  });

  const register = (body: object, ip = freshIp()) => t.http().post('/api/auth/register').set('X-Forwarded-For', ip).send(body);
  const login = (email: string, password: string, ip = freshIp()) =>
    t.http().post('/api/auth/login').set('X-Forwarded-For', ip).send({ email, password });
  const me = (token: string) => t.http().get('/api/me').set('Authorization', `Bearer ${token}`);
  const changePassword = (token: string, currentPassword: string, newPassword: string) =>
    t.http().post('/api/me/password').set('Authorization', `Bearer ${token}`).send({ currentPassword, newPassword });
  const logoutAll = (token: string) => t.http().post('/api/me/logout-all').set('Authorization', `Bearer ${token}`);
  const tokenOf = (u: { id: string; role: 'USER' | 'ADMIN'; tokenVersion: number }) => signToken(u);

  it('happy: register → 201 {token, user} with preferredLocale null; the token opens GET /me', async () => {
    const res = await register({ name: 'Lan', email: 'Lan@Example.com', password: 'password1' });
    expect(res.status).toBe(201);
    expect(res.body.user).toEqual({ id: expect.any(String), name: 'Lan', email: 'Lan@Example.com', role: 'USER', preferredLocale: null });
    expect(res.headers['cache-control']).toBe('no-store');
    const m = await me(res.body.token);
    expect(m.status).toBe(200);
    expect(m.body).toEqual({ ...res.body.user, mustChangePassword: false });
  });

  it('edge: register with locale → preferredLocale stored', async () => {
    const res = await register({ name: 'Lan', email: 'lan@example.com', password: 'password1', locale: 'vi' });
    expect(res.status).toBe(201);
    expect(res.body.user.preferredLocale).toBe('vi');
  });

  it('negative: the same email in another case → 409 EMAIL_TAKEN', async () => {
    await register({ name: 'Lan', email: 'lan@example.com', password: 'password1' });
    const res = await register({ name: 'Lan 2', email: 'LAN@example.com', password: 'password1' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('EMAIL_TAKEN');
  });

  it('validation: bad register body → 400 VALIDATION_FAILED with fields; unknown field refused', async () => {
    const res = await register({ name: '', email: 'nope', password: '1234567' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect(res.body.fields.map((f: { field: string }) => f.field)).toEqual(['name', 'email', 'password']);
    const extra = await register({ name: 'Lan', email: 'lan@example.com', password: 'password1', role: 'ADMIN' });
    expect(extra.status).toBe(400);
    expect(extra.body.fields).toEqual([{ field: 'role', rule: 'unknownField', params: {} }]);
    const badLocale = await register({ name: 'Lan', email: 'lan@example.com', password: 'password1', locale: 'fr' });
    expect(badLocale.status).toBe(400);
    expect(badLocale.body.fields[0]).toMatchObject({ field: 'locale', rule: 'oneOf' });
  });

  it('happy: login → 200 {token, user, mustChangePassword}', async () => {
    const u = await insertUser({ email: 'lan@example.com', name: 'Lan' });
    const res = await login('LAN@example.com', u.password);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      token: expect.any(String),
      user: { id: u.id, name: 'Lan', email: 'lan@example.com', role: 'USER', preferredLocale: null },
      mustChangePassword: false,
    });
    expect((await me(res.body.token)).status).toBe(200);
  });

  it('negative: wrong password → 401 with the same body as an unknown email', async () => {
    const u = await insertUser();
    const wrong = await login(u.email, 'wrong-password');
    const unknown = await login('nobody@example.com', 'wrong-password');
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    const strip = ({ requestId: _r, ...rest }: Record<string, unknown>) => rest;
    expect(strip(wrong.body)).toEqual(strip(unknown.body));
    expect(wrong.body.code).toBe('INVALID_CREDENTIALS');
  });

  it('negative: a DISABLED user with the right password → 403 ACCOUNT_DISABLED', async () => {
    const u = await insertUser({ status: 'DISABLED' });
    const res = await login(u.email, u.password);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ACCOUNT_DISABLED');
  });

  it('edge: the 6th failure for (ip,email) → 429 TOO_MANY_ATTEMPTS + Retry-After; another IP is allowed', async () => {
    const u = await insertUser();
    const ip = freshIp();
    for (let i = 0; i < 5; i++) expect((await login(u.email, 'wrong-password', ip)).status).toBe(401);
    const locked = await login(u.email, u.password, ip);
    expect(locked.status).toBe(429);
    expect(locked.body.code).toBe('TOO_MANY_ATTEMPTS');
    const retry = Number(locked.headers['retry-after']);
    expect(retry).toBeGreaterThan(0);
    expect(retry).toBeLessThanOrEqual(900);
    expect(locked.body.params).toEqual({ retryAfter: retry });
    expect((await login(u.email, u.password, freshIp())).status).toBe(200);
  });

  it('edge: Redis keys of the login counters hold sha256(lower(email)), never the email', async () => {
    const email = 'Secret.Person@Example.com';
    await login(email, 'wrong-password');
    const keys = await testRedis().keys('*');
    const counters = keys.filter((k) => k.includes('loginfail'));
    expect(counters.length).toBeGreaterThanOrEqual(2);
    expect(counters.every((k) => k.includes(sha256(email.toLowerCase())))).toBe(true);
    expect(keys.some((k) => k.toLowerCase().includes('secret.person'))).toBe(false);
  });

  it('edge: /auth/* ignores Authorization — an expired token does not block login', async () => {
    const u = await insertUser();
    const expired = signToken(u, -60);
    const res = await t
      .http()
      .post('/api/auth/login')
      .set('X-Forwarded-For', freshIp())
      .set('Authorization', `Bearer ${expired}`)
      .send({ email: u.email, password: u.password });
    expect(res.status).toBe(200);
  });

  it('negative: an expired token → 401 UNAUTHENTICATED (FR-002)', async () => {
    const u = await insertUser();
    const res = await me(signToken(u, -60));
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('UNAUTHENTICATED');
  });

  it('negative: a token with an old tv → 401 UNAUTHENTICATED', async () => {
    const u = await insertUser({ tokenVersion: 2 });
    const res = await me(tokenOf({ ...u, tokenVersion: 1 }));
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('UNAUTHENTICATED');
  });

  it('happy: GET /me includes mustChangePassword', async () => {
    const u = await insertUser({ mustChangePassword: true });
    const res = await me(tokenOf(u));
    expect(res.status).toBe(200);
    expect(res.body.mustChangePassword).toBe(true);
  });

  it('happy: POST /me/password → 200 {token}; the old token 401; the new one works even past a stale auth cache entry', async () => {
    const u = await insertUser();
    const old = tokenOf(u);
    expect((await me(old)).status).toBe(200); // warms user:{id}:auth with tokenVersion 1
    const authKey = `seats:v1:user:${u.id}:auth`;
    const staleEnvelope = await testRedis().get(authKey);
    expect(staleEnvelope).not.toBeNull();
    const res = await changePassword(old, u.password, 'new-password-1');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ token: expect.any(String) });
    expect((await me(old)).status).toBe(401);
    // Put the pre-change entry back: the new token's tv is above the cached tokenVersion → DB re-read (R§3 step 3).
    await testRedis().set(authKey, staleEnvelope!, 'PX', 60000);
    expect((await me(res.body.token)).status).toBe(200);
    expect((await login(u.email, 'new-password-1')).status).toBe(200);
    expect((await login(u.email, u.password)).status).toBe(401);
  });

  it('negative: wrong current password → 400 INVALID_CURRENT_PASSWORD; short new one → 400 VALIDATION_FAILED', async () => {
    const u = await insertUser();
    const wrong = await changePassword(tokenOf(u), 'not-my-password', 'new-password-1');
    expect(wrong.status).toBe(400);
    expect(wrong.body.code).toBe('INVALID_CURRENT_PASSWORD');
    const short = await changePassword(tokenOf(u), u.password, 'short');
    expect(short.status).toBe(400);
    expect(short.body.code).toBe('VALIDATION_FAILED');
    expect(short.body.fields).toEqual([{ field: 'newPassword', rule: 'minLength', params: { min: 8 } }]);
  });

  it('edge: 5 wrong current passwords → the 6th change is 429 TOO_MANY_ATTEMPTS', async () => {
    const u = await insertUser();
    const tok = tokenOf(u);
    for (let i = 0; i < 5; i++) expect((await changePassword(tok, 'not-my-password', 'new-password-1')).status).toBe(400);
    const res = await changePassword(tok, u.password, 'new-password-1');
    expect(res.status).toBe(429);
    expect(res.body.code).toBe('TOO_MANY_ATTEMPTS');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('happy: POST /me/logout-all → 204; every old token 401', async () => {
    const u = await insertUser();
    const a = tokenOf(u);
    const b = (await login(u.email, u.password)).body.token as string;
    expect((await me(a)).status).toBe(200);
    expect((await logoutAll(a)).status).toBe(204);
    expect((await me(a)).status).toBe(401);
    expect((await me(b)).status).toBe(401);
  });

  it('happy: PATCH /me/preferences → 200; GET /me shows it; a bad value → 400', async () => {
    const u = await insertUser();
    const tok = tokenOf(u);
    const res = await t.http().patch('/api/me/preferences').set('Authorization', `Bearer ${tok}`).send({ preferredLocale: 'vi' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ preferredLocale: 'vi' });
    expect((await me(tok)).body.preferredLocale).toBe('vi');
    const bad = await t.http().patch('/api/me/preferences').set('Authorization', `Bearer ${tok}`).send({ preferredLocale: 'fr' });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('VALIDATION_FAILED');
  });

  it('edge: must_change_password → logout-all 403 PASSWORD_CHANGE_REQUIRED; after POST /me/password it is cleared and logout-all 204', async () => {
    const u = await insertUser({ mustChangePassword: true });
    const tok = tokenOf(u);
    const gated = await logoutAll(tok);
    expect(gated.status).toBe(403);
    expect(gated.body.code).toBe('PASSWORD_CHANGE_REQUIRED');
    const changed = await changePassword(tok, u.password, 'new-password-1');
    expect(changed.status).toBe(200);
    const fresh = changed.body.token as string;
    expect((await me(fresh)).body.mustChangePassword).toBe(false);
    expect((await logoutAll(fresh)).status).toBe(204);
  });

  it('validation: assertConfig() rejects a 31-char JWT_SECRET (guard: T038)', () => {
    expect(() => assertConfig({ ...t.config, jwtSecret: 'x'.repeat(31) })).toThrow(/JWT_SECRET/);
    expect(() => assertConfig({ ...t.config, jwtSecret: 'x'.repeat(32) })).not.toThrow();
  });

  it('negative (coverage review): a valid token for a user that does not exist → 401 UNAUTHENTICATED', async () => {
    const token = new JwtService({ secret: t.config.jwtSecret }).sign({ sub: '0190a6f0-0000-7000-8000-00000000dead', role: 'USER', tv: 1 });
    const res = await t.http().get('/api/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('UNAUTHENTICATED');
  });
});
