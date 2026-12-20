import * as http from 'node:http';
import { MikroORM } from '@mikro-orm/postgresql';
import { v7 as uuidv7 } from 'uuid';
import { ORM_READ } from '../../src/app.module';
import { AdminAuditEntity } from '../../src/admin/infrastructure/persistence/admin-audit.entity';
import { RegistrationEntity } from '../../src/events/infrastructure/persistence/registration.entity';
import { UserEntity } from '../../src/identity/infrastructure/persistence/user.entity';
import { OutboxEventEntity } from '../../src/shared/infrastructure/persistence/outbox-event.entity';
import { signToken } from '../support/auth';
import { createTestApp, ik, TestApp } from '../support/create-test-app';
import { resetDb, testEm } from '../support/db';
import { addRegistration, insertEvent, insertUser, TestUser } from '../support/factories';
import { flush } from '../support/redis';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let ipSeq = 0;
const freshIp = () => `10.9.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`;

/** T091: the admin users routes (US11; contracts/api.md §Admin, R§5, R§10, R§13, FR-017, FR-030) with real JWTs. */
describe('admin users (US11)', () => {
  let t: TestApp;
  let admin: TestUser;
  const bearer = (u: { id: string; role: 'USER' | 'ADMIN'; tokenVersion: number }) => `Bearer ${signToken(u)}`;
  const get = (path: string, as: TestUser = admin) => t.http().get(`/api${path}`).set('Authorization', bearer(as));
  const send = (method: 'post' | 'patch' | 'delete', path: string, body?: object, o: { key?: string | null; as?: TestUser; ifMatch?: string } = {}) => {
    let req = t.http()[method](`/api${path}`).set('Authorization', bearer(o.as ?? admin));
    if (o.key !== null) req = req.set('Idempotency-Key', o.key ?? ik());
    if (o.ifMatch !== undefined) req = req.set('If-Match', o.ifMatch);
    return body === undefined ? req : req.send(body);
  };
  const audits = async (action?: string) => (await testEm()).find(AdminAuditEntity, action ? { action: action as never } : {}, { orderBy: { id: 'asc' } });
  const userRow = async (id: string) => (await testEm()).findOneOrFail(UserEntity, id, { refresh: true });
  const setCreatedAt = async (id: string, at: Date) => (await testEm()).nativeUpdate(UserEntity, { id }, { createdAt: at });

  beforeAll(async () => {
    t = await createTestApp({ auth: 'jwt', scheduler: false });
  });
  afterAll(async () => t?.close());

  describe('routes', () => {
    beforeEach(async () => {
      t.hooks.reset();
      await resetDb();
      await flush();
      admin = await insertUser({ role: 'ADMIN', name: 'Root' });
    });

    describe('list and detail', () => {
      it('happy: page of {id,name,email,role,status,createdAt} with total; email is present; DELETED hidden', async () => {
        const lan = await insertUser({ name: 'Lan', email: 'lan@seats.test' });
        await insertUser({ name: 'Gone', status: 'DELETED' });
        const res = await get('/admin/users?role=USER');
        expect(res.status).toBe(200);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.body).toEqual({
          items: [{ id: lan.id, name: 'Lan', email: 'lan@seats.test', role: 'USER', status: 'ACTIVE', createdAt: expect.any(String) }],
          page: 1,
          pageSize: 20,
          total: 1,
        });
      });

      it('happy: status=DELETED shows deleted users as {name: null, deleted: true}', async () => {
        const gone = await insertUser({ name: 'Deleted user', status: 'DELETED', email: 'deleted+x@invalid' });
        const res = await get('/admin/users?status=DELETED');
        expect(res.body.items).toEqual([expect.objectContaining({ id: gone.id, name: null, deleted: true, status: 'DELETED' })]);
        expect(res.body.total).toBe(1);
      });

      it('filter q: LIKE wildcards and backslash are literal; matches name or email, any case', async () => {
        const pct = await insertUser({ name: 'a%b' });
        const und = await insertUser({ name: 'a_b' });
        const x = await insertUser({ name: 'axb' });
        const bs = await insertUser({ name: 'a\\b' });
        const mail = await insertUser({ name: 'Zed', email: 'needle@seats.test' });
        const ids = async (q: string) => (await get('/admin/users').query({ q })).body.items.map((i: { id: string }) => i.id).sort();
        expect(await ids('a%b')).toEqual([pct.id]);
        expect(await ids('a_b')).toEqual([und.id]);
        expect(await ids('a\\b')).toEqual([bs.id]);
        expect(await ids('AXB')).toEqual([x.id]);
        expect(await ids('NEEDLE@')).toEqual([mail.id]);
        expect((await get('/admin/users').query({ q: 'a'.repeat(101) })).status).toBe(400);
      });

      it('filters role and status', async () => {
        const off = await insertUser({ status: 'DISABLED' });
        const adm = await insertUser({ role: 'ADMIN' });
        const ids = async (qs: string) => (await get(`/admin/users?${qs}`)).body.items.map((i: { id: string }) => i.id).sort();
        expect(await ids('status=DISABLED')).toEqual([off.id]);
        expect(await ids('role=ADMIN')).toEqual([admin.id, adm.id].sort());
        expect(await ids('role=ADMIN&status=ACTIVE')).toEqual([admin.id, adm.id].sort());
        expect((await get('/admin/users?role=ROOT')).body.fields).toEqual([{ field: 'role', rule: 'oneOf', params: { values: ['USER', 'ADMIN'] } }]);
      });

      it('filters createdFrom (inclusive) and createdTo (exclusive)', async () => {
        const a = await insertUser();
        const b = await insertUser();
        const c = await insertUser();
        await setCreatedAt(a.id, new Date('2026-12-01T00:00:00Z'));
        await setCreatedAt(b.id, new Date('2026-12-02T00:00:00Z'));
        await setCreatedAt(c.id, new Date('2026-12-03T00:00:00Z'));
        const ids = async (from: string, to: string) =>
          (await get('/admin/users').query({ role: 'USER', createdFrom: from, createdTo: to })).body.items.map((i: { id: string }) => i.id).sort();
        expect(await ids('2026-12-02T00:00:00Z', '2026-12-03T00:00:00Z')).toEqual([b.id]);
        expect(await ids('2026-12-02T00:00:00Z', '2026-12-04T00:00:00Z')).toEqual([b.id, c.id].sort());
        expect(await ids('2026-12-01T07:00:00+07:00', '2026-12-02T00:00:00Z')).toEqual([a.id]);
        expect((await get('/admin/users?createdFrom=yesterday')).status).toBe(400);
      });

      it('sort: allow-list name | email | createdAt, ties broken by id; a field outside the list → 400', async () => {
        const same = [await insertUser({ name: 'Same' }), await insertUser({ name: 'Same' }), await insertUser({ name: 'Same' })];
        const asc = same.map((u) => u.id).sort();
        for (const dir of ['asc', 'desc']) {
          const res = await get(`/admin/users?role=USER&sort=name:${dir}`);
          expect(res.body.items.map((i: { id: string }) => i.id)).toEqual(asc);
        }
        const byEmail = await get('/admin/users?role=USER&sort=email:desc');
        const emails = byEmail.body.items.map((i: { email: string }) => i.email);
        expect(emails).toEqual([...emails].sort().reverse());
        expect((await get('/admin/users?sort=passwordHash:asc')).body.fields).toEqual([{ field: 'sort', rule: 'sort', params: {} }]);
      });

      it('paging: sizes 20, 50, 100 only; page 1–500 (page 500 is empty, 501 → 400)', async () => {
        for (let i = 0; i < 3; i++) await insertUser();
        for (const size of [20, 50, 100]) expect((await get(`/admin/users?pageSize=${size}`)).body).toMatchObject({ page: 1, pageSize: size, total: 4 });
        expect((await get('/admin/users?pageSize=25')).status).toBe(400);
        const p2 = await get('/admin/users?role=USER&pageSize=20&page=2');
        expect(p2.body).toMatchObject({ items: [], page: 2, total: 3 });
        expect((await get('/admin/users?page=500')).status).toBe(200);
        expect((await get('/admin/users?page=501')).body.fields).toEqual([{ field: 'page', rule: 'max', params: { max: 500 } }]);
      });

      it('detail: user with detailsVersion, ETag "<detailsVersion>", email present; unknown → 404; bad id → 400', async () => {
        const u = await insertUser({ name: 'Lan', email: 'lan@seats.test', preferredLocale: 'vi' });
        const res = await get(`/admin/users/${u.id}`);
        expect(res.status).toBe(200);
        expect(res.headers.etag).toBe('"1"');
        expect(res.body).toEqual({
          id: u.id,
          name: 'Lan',
          email: 'lan@seats.test',
          role: 'USER',
          status: 'ACTIVE',
          createdAt: expect.any(String),
          preferredLocale: 'vi',
          mustChangePassword: false,
          detailsVersion: 1,
        });
        expect((await get(`/admin/users/${uuidv7()}`)).body.code).toBe('NOT_FOUND');
        expect((await get('/admin/users/not-a-uuid')).status).toBe(400);
      });

      it('negative: a USER token → 403 FORBIDDEN, no token → 401', async () => {
        const u = await insertUser();
        expect((await get('/admin/users', u)).status).toBe(403);
        expect((await t.http().get('/api/admin/users')).status).toBe(401);
      });
    });

    describe('create', () => {
      it('happy: 201 {id}, no email in the answer; the user logs in with the temporary password and must change it; one USER_CREATE audit row, redacted', async () => {
        const key = ik();
        const payload = { name: ' Ann ', email: 'Ann@Seats.test', role: 'ADMIN', temporaryPassword: 'temp-pass-1' };
        const res = await send('post', '/admin/users', payload, { key });
        expect(res.status).toBe(201);
        expect(res.body).toEqual({ id: expect.any(String) });
        expect(JSON.stringify(res.body)).not.toContain('@');
        const row = await userRow(res.body.id);
        expect(row).toMatchObject({ name: 'Ann', email: 'Ann@Seats.test', role: 'ADMIN', status: 'ACTIVE', mustChangePassword: true });
        const login = await t.http().post('/api/auth/login').set('X-Forwarded-For', freshIp()).send({ email: 'ann@seats.test', password: 'temp-pass-1' });
        expect(login.status).toBe(200);
        expect(login.body.mustChangePassword).toBe(true);
        const rows = await audits();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          action: 'USER_CREATE',
          actorId: admin.id,
          targetType: 'user',
          targetId: res.body.id,
          before: null,
          after: { name: '<redacted>', email: '<redacted>', role: 'ADMIN', status: 'ACTIVE' },
          requestId: res.headers['x-request-id'],
        });
        const replay = await send('post', '/admin/users', payload, { key });
        expect([replay.status, replay.headers['idempotent-replayed'], replay.body]).toEqual([201, 'true', res.body]);
        expect(await audits()).toHaveLength(1);
      });

      it('negative: EMAIL_TAKEN (any case) 409; validation 400 with fields; no key 400; USER 403', async () => {
        await insertUser({ email: 'taken@seats.test' });
        const body = { name: 'X', email: 'TAKEN@seats.test', role: 'USER', temporaryPassword: 'temp-pass-1' };
        expect((await send('post', '/admin/users', body)).body.code).toBe('EMAIL_TAKEN');
        const bad = await send('post', '/admin/users', { name: '', email: 'nope', role: 'USER', temporaryPassword: 'short' });
        expect(bad.status).toBe(400);
        expect(bad.body.fields.map((f: { field: string }) => f.field)).toEqual(['name', 'email', 'temporaryPassword']);
        expect((await send('post', '/admin/users', { ...body, role: 'ROOT' })).status).toBe(400);
        expect((await send('post', '/admin/users', { ...body, extra: 1 })).status).toBe(400);
        expect((await send('post', '/admin/users', { ...body, email: 'free@seats.test' }, { key: null })).body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
        expect((await send('post', '/admin/users', { ...body, email: 'free@seats.test' }, { as: await insertUser() })).status).toBe(403);
        expect(await audits()).toHaveLength(0);
      });
    });

    describe('update (PATCH)', () => {
      it('happy: If-Match "1" → 200 {id, detailsVersion: 2}, no email; weak W/"2" accepted; audit USER_UPDATE redacted; UserUpdated events', async () => {
        const u = await insertUser({ name: 'Lan', email: 'lan@seats.test' });
        const res = await send('patch', `/admin/users/${u.id}`, { name: 'Lan B', email: 'lanb@seats.test' }, { ifMatch: '"1"' });
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ id: u.id, detailsVersion: 2 });
        const weak = await send('patch', `/admin/users/${u.id}`, { name: 'Lan C' }, { ifMatch: 'W/"2"' });
        expect(weak.body).toEqual({ id: u.id, detailsVersion: 3 });
        expect(await userRow(u.id)).toMatchObject({ name: 'Lan C', email: 'lanb@seats.test', detailsVersion: 3 });
        const rows = await audits('USER_UPDATE');
        expect(rows[0]).toMatchObject({
          targetId: u.id,
          before: { name: '<redacted>', email: '<redacted>', role: 'USER' },
          after: { name: '<redacted>', email: '<redacted>', role: 'USER' },
        });
        const events = await (await testEm()).find(OutboxEventEntity, { type: 'UserUpdated', aggregateId: u.id });
        expect(events).toHaveLength(2);
      });

      it('check order 404 → 428 → 412 → 409, and the malformed header → 400', async () => {
        const u = await insertUser();
        expect((await send('patch', `/admin/users/${uuidv7()}`, { name: 'X' })).body.code).toBe('NOT_FOUND');
        expect((await send('patch', `/admin/users/${u.id}`, { name: 'X' })).body.code).toBe('PRECONDITION_REQUIRED');
        const stale = await send('patch', `/admin/users/${u.id}`, { name: 'X' }, { ifMatch: '"9"' });
        expect([stale.status, stale.body.code]).toEqual([412, 'VERSION_CONFLICT']);
        expect((await send('patch', `/admin/users/${u.id}`, { name: 'X' }, { ifMatch: 'abc' })).status).toBe(400);
        const gone = await insertUser({ status: 'DELETED' });
        expect((await send('patch', `/admin/users/${gone.id}`, { name: 'X' }, { ifMatch: '"9"' })).status).toBe(412);
        expect((await send('patch', `/admin/users/${gone.id}`, { name: 'X' }, { ifMatch: '"1"' })).body.code).toBe('USER_DELETED');
        expect(await audits()).toHaveLength(0);
      });

      it('a language change between GET and PATCH does not change details_version → 200 (CT-10)', async () => {
        const u = await insertUser({ preferredLocale: 'en' });
        const etag = (await get(`/admin/users/${u.id}`)).headers.etag;
        const lang = await t.http().patch('/api/me/preferences').set('Authorization', bearer(u)).send({ preferredLocale: 'vi' });
        expect(lang.status).toBe(200);
        const res = await send('patch', `/admin/users/${u.id}`, { name: 'Renamed' }, { ifMatch: etag });
        expect(res.status).toBe(200);
      });

      it('a second PATCH with the old If-Match after a change → 412 (CT-9)', async () => {
        const u = await insertUser();
        expect((await send('patch', `/admin/users/${u.id}`, { name: 'A' }, { ifMatch: '"1"' })).status).toBe(200);
        expect((await send('patch', `/admin/users/${u.id}`, { name: 'B' }, { ifMatch: '"1"' })).status).toBe(412);
      });

      it('role change revokes the target tokens; SELF_ACTION on own demotion; same values → no change, no audit row', async () => {
        const u = await insertUser();
        const oldToken = bearer(u);
        const res = await send('patch', `/admin/users/${u.id}`, { role: 'ADMIN' }, { ifMatch: '"1"' });
        expect(res.status).toBe(200);
        expect((await t.http().get('/api/me').set('Authorization', oldToken)).status).toBe(401);
        expect((await userRow(u.id)).tokenVersion).toBe(2);
        const self = await send('patch', `/admin/users/${admin.id}`, { role: 'USER' }, { ifMatch: '"1"' });
        expect([self.status, self.body.code]).toEqual([409, 'SELF_ACTION']);
        const before = (await audits()).length;
        const same = await send('patch', `/admin/users/${u.id}`, { name: (await userRow(u.id)).name }, { ifMatch: '"2"' });
        expect([same.status, same.body]).toEqual([200, { id: u.id, detailsVersion: 2 }]);
        expect(await audits()).toHaveLength(before);
      });

      it('EMAIL_TAKEN 409; validation: empty body and bad fields → 400', async () => {
        const a = await insertUser();
        await insertUser({ email: 'taken@seats.test' });
        expect((await send('patch', `/admin/users/${a.id}`, { email: 'Taken@seats.test' }, { ifMatch: '"1"' })).body.code).toBe('EMAIL_TAKEN');
        const empty = await send('patch', `/admin/users/${a.id}`, {}, { ifMatch: '"1"' });
        expect(empty.body.fields).toEqual([{ field: 'body', rule: 'atLeastOneField', params: {} }]);
        expect((await send('patch', `/admin/users/${a.id}`, { email: 'nope' }, { ifMatch: '"1"' })).status).toBe(400);
        expect((await userRow(a.id)).detailsVersion).toBe(1);
      });
    });

    describe('disable, enable, reset password, delete', () => {
      it('disable: 200 {id,status}, no email; tokens revoked; login refused; audit; enable revokes again and restores the login', async () => {
        const u = await insertUser({ password: 'Passw0rd!one' });
        const oldToken = bearer(u);
        expect((await t.http().get('/api/me').set('Authorization', oldToken)).status).toBe(200);
        const res = await send('post', `/admin/users/${u.id}/disable`);
        expect(res.body).toEqual({ id: u.id, status: 'DISABLED' });
        expect(JSON.stringify(res.body)).not.toContain('@');
        expect((await t.http().get('/api/me').set('Authorization', oldToken)).status).toBe(401);
        const login = (ip = freshIp()) => t.http().post('/api/auth/login').set('X-Forwarded-For', ip).send({ email: u.email, password: 'Passw0rd!one' });
        expect((await login()).body.code).toBe('ACCOUNT_DISABLED');
        expect((await audits('USER_DISABLE'))[0]).toMatchObject({ targetId: u.id, before: { status: 'ACTIVE' }, after: { status: 'DISABLED' } });
        const on = await send('post', `/admin/users/${u.id}/enable`);
        expect(on.body).toEqual({ id: u.id, status: 'ACTIVE' });
        expect((await t.http().get('/api/me').set('Authorization', oldToken)).status).toBe(401);
        expect((await login()).status).toBe(200);
        expect((await userRow(u.id)).tokenVersion).toBe(3);
        expect(await audits('USER_ENABLE')).toHaveLength(1);
      });

      it('no-ops: disable of a DISABLED user and enable of an ACTIVE one → 200, no change, no audit row', async () => {
        const off = await insertUser({ status: 'DISABLED' });
        const on = await insertUser();
        expect((await send('post', `/admin/users/${off.id}/disable`)).body).toEqual({ id: off.id, status: 'DISABLED' });
        expect((await send('post', `/admin/users/${on.id}/enable`)).body).toEqual({ id: on.id, status: 'ACTIVE' });
        expect(await audits()).toHaveLength(0);
        expect((await userRow(on.id)).tokenVersion).toBe(1);
      });

      it('negative: DELETED → USER_DELETED; self disable → SELF_ACTION; unknown → 404', async () => {
        const gone = await insertUser({ status: 'DELETED' });
        expect((await send('post', `/admin/users/${gone.id}/disable`)).body.code).toBe('USER_DELETED');
        expect((await send('post', `/admin/users/${gone.id}/enable`)).body.code).toBe('USER_DELETED');
        expect((await send('post', `/admin/users/${admin.id}/disable`)).body.code).toBe('SELF_ACTION');
        expect((await send('post', `/admin/users/${uuidv7()}/disable`)).body.code).toBe('NOT_FOUND');
        expect(await audits()).toHaveLength(0);
      });

      it('reset-password: 204, tokens revoked, the temporary password logs in with must_change_password; the audit row holds no secret', async () => {
        const u = await insertUser({ password: 'Passw0rd!old' });
        const oldToken = bearer(u);
        const res = await send('post', `/admin/users/${u.id}/reset-password`, { temporaryPassword: 'temp-pass-9' });
        expect([res.status, res.text]).toEqual([204, '']);
        expect((await t.http().get('/api/me').set('Authorization', oldToken)).status).toBe(401);
        const login = (password: string) => t.http().post('/api/auth/login').set('X-Forwarded-For', freshIp()).send({ email: u.email, password });
        expect((await login('Passw0rd!old')).status).toBe(401);
        const fresh = await login('temp-pass-9');
        expect([fresh.status, fresh.body.mustChangePassword]).toEqual([200, true]);
        const rows = await audits('USER_RESET_PASSWORD');
        expect(rows).toHaveLength(1);
        expect(JSON.stringify(rows)).not.toContain('temp-pass-9');
        expect((await send('post', `/admin/users/${admin.id}/reset-password`, { temporaryPassword: 'temp-pass-9' })).body.code).toBe('SELF_ACTION');
        const gone = await insertUser({ status: 'DELETED' });
        expect((await send('post', `/admin/users/${gone.id}/reset-password`, { temporaryPassword: 'temp-pass-9' })).body.code).toBe('USER_DELETED');
        expect((await send('post', `/admin/users/${u.id}/reset-password`, { temporaryPassword: 'short' })).body.fields).toEqual([
          { field: 'temporaryPassword', rule: 'minLength', params: { min: 8 } },
        ]);
      });

      it('delete: 202 {id}; detail shows name null + deleted true; login fails; UserDeleted event; deleting again → 202 with no new audit row', async () => {
        const u = await insertUser({ name: 'Lan', password: 'Passw0rd!one' });
        const oldToken = bearer(u);
        const res = await send('delete', `/admin/users/${u.id}`);
        expect([res.status, res.body]).toEqual([202, { id: u.id }]);
        const detail = await get(`/admin/users/${u.id}`);
        expect(detail.body).toMatchObject({ id: u.id, name: null, deleted: true, status: 'DELETED' });
        expect(detail.body.email).toBe(`deleted+${u.id}@invalid`);
        expect((await t.http().get('/api/me').set('Authorization', oldToken)).status).toBe(401);
        const login = await t.http().post('/api/auth/login').set('X-Forwarded-For', freshIp()).send({ email: u.email, password: 'Passw0rd!one' });
        expect(login.body.code).toBe('INVALID_CREDENTIALS');
        expect(await (await testEm()).count(OutboxEventEntity, { type: 'UserDeleted', aggregateId: u.id })).toBe(1);
        const again = await send('delete', `/admin/users/${u.id}`);
        expect([again.status, again.body]).toEqual([202, { id: u.id }]);
        expect(await audits('USER_DELETE')).toHaveLength(1);
        expect((await send('delete', `/admin/users/${admin.id}`)).body.code).toBe('SELF_ACTION');
        expect((await send('delete', `/admin/users/${uuidv7()}`)).status).toBe(404);
      });

      it('delete: spots on not-started events are freed within 5 s by user-deletion (waitlist promoted); spots on started events are kept (FR-017)', async () => {
        const org = await insertUser();
        const target = await insertUser({ name: 'Target' });
        const waiter = await insertUser({ name: 'Waiter' });
        const open = await insertEvent({ createdBy: org.id, capacity: 1 });
        const started = await insertEvent({ createdBy: org.id, capacity: 5, startsAt: new Date(Date.now() - 3600_000) });
        const keep = await addRegistration(started.id, target.id, 'CONFIRMED');
        const mine = await addRegistration(open.id, target.id, 'CONFIRMED');
        const next = await addRegistration(open.id, waiter.id, 'WAITLISTED');
        expect((await send('delete', `/admin/users/${target.id}`)).status).toBe(202);
        const em = await testEm();
        const deadline = Date.now() + 5000;
        let status = '';
        while (Date.now() < deadline) {
          status = (await em.findOneOrFail(RegistrationEntity, next.id, { refresh: true })).status;
          if (status === 'CONFIRMED') break;
          await sleep(50);
        }
        expect(status).toBe('CONFIRMED');
        expect(await em.findOneOrFail(RegistrationEntity, mine.id, { refresh: true })).toMatchObject({ status: 'CANCELLED', cancelledBy: 'USER_DELETED' });
        expect((await em.findOneOrFail(RegistrationEntity, keep.id, { refresh: true })).status).toBe('CONFIRMED');
      });
    });

    describe('bulk', () => {
      it('happy: per-item {id, ok, code?}; a no-op item is ok; USER_DELETED / SELF_ACTION / NOT_FOUND item codes; one audit row per changed item; no email', async () => {
        const a = await insertUser();
        const b = await insertUser({ status: 'DISABLED' });
        const gone = await insertUser({ status: 'DELETED' });
        const missing = uuidv7();
        const res = await send('post', '/admin/users/bulk', { action: 'disable', ids: [a.id, b.id, gone.id, admin.id, missing] });
        expect(res.status).toBe(200);
        const by = Object.fromEntries(res.body.results.map((r: { id: string }) => [r.id, r]));
        expect(by[a.id]).toEqual({ id: a.id, ok: true });
        expect(by[b.id]).toEqual({ id: b.id, ok: true });
        expect(by[gone.id]).toEqual({ id: gone.id, ok: false, code: 'USER_DELETED' });
        expect(by[admin.id]).toEqual({ id: admin.id, ok: false, code: 'SELF_ACTION' });
        expect(by[missing]).toEqual({ id: missing, ok: false, code: 'NOT_FOUND' });
        expect(res.body.results).toHaveLength(5);
        expect(JSON.stringify(res.body)).not.toContain('@');
        expect((await audits('USER_DISABLE')).map((r) => r.targetId)).toEqual([a.id]);
        expect((await userRow(a.id)).status).toBe('DISABLED');
      });

      it('enable and delete items answer what the single routes answer; delete queues UserDeleted per user', async () => {
        const off = await insertUser({ status: 'DISABLED' });
        const x = await insertUser();
        const y = await insertUser();
        const en = await send('post', '/admin/users/bulk', { action: 'enable', ids: [off.id, x.id] });
        expect(en.body.results.map((r: { ok: boolean }) => r.ok)).toEqual([true, true]);
        expect(await audits('USER_ENABLE')).toHaveLength(1);
        const del = await send('post', '/admin/users/bulk', { action: 'delete', ids: [x.id, y.id] });
        expect(del.body.results.every((r: { ok: boolean }) => r.ok)).toBe(true);
        expect(await audits('USER_DELETE')).toHaveLength(2);
        expect(await (await testEm()).count(OutboxEventEntity, { type: 'UserDeleted' })).toBe(2);
        const again = await send('post', '/admin/users/bulk', { action: 'delete', ids: [x.id] });
        expect(again.body.results).toEqual([{ id: x.id, ok: true }]);
        expect(await audits('USER_DELETE')).toHaveLength(2);
      });

      it('replay: the same key and ids → the stored answer, Idempotent-Replayed, no new audit rows; the same key with other ids → 422', async () => {
        const a = await insertUser();
        const b = await insertUser();
        const key = ik();
        const first = await send('post', '/admin/users/bulk', { action: 'disable', ids: [a.id] }, { key });
        const replay = await send('post', '/admin/users/bulk', { action: 'disable', ids: [a.id] }, { key });
        expect([replay.status, replay.headers['idempotent-replayed'], replay.body]).toEqual([200, 'true', first.body]);
        expect(await audits('USER_DISABLE')).toHaveLength(1);
        const other = await send('post', '/admin/users/bulk', { action: 'disable', ids: [a.id, b.id] }, { key });
        expect([other.status, other.body.code]).toEqual([422, 'IDEMPOTENCY_KEY_MISMATCH']);
        const otherAction = await send('post', '/admin/users/bulk', { action: 'enable', ids: [a.id] }, { key });
        expect(otherAction.status).toBe(422);
      });

      it('validation: ids 1–100 unique uuids, action from the list, a client key starting "bulk:" → 400, no key → 400', async () => {
        const id = uuidv7();
        expect((await send('post', '/admin/users/bulk', { action: 'disable', ids: [] })).status).toBe(400);
        expect((await send('post', '/admin/users/bulk', { action: 'disable', ids: Array.from({ length: 101 }, () => uuidv7()) })).status).toBe(400);
        expect((await send('post', '/admin/users/bulk', { action: 'disable', ids: [id, id] })).status).toBe(400);
        expect((await send('post', '/admin/users/bulk', { action: 'disable', ids: ['nope'] })).status).toBe(400);
        expect((await send('post', '/admin/users/bulk', { action: 'promote', ids: [id] })).status).toBe(400);
        expect((await send('post', '/admin/users/bulk', { action: 'disable', ids: [id] }, { key: 'bulk:abc' })).status).toBe(400);
        expect((await send('post', '/admin/users/bulk', { action: 'disable', ids: [id] }, { key: null })).body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
        expect((await send('post', '/admin/users/bulk', { action: 'disable', ids: [id] }, { as: await insertUser() })).status).toBe(403);
      });
    });

    describe('registrations of a user (FR-030)', () => {
      it('status filter and paging; waitlisted rows carry their position; unknown user → 404', async () => {
        const org = await insertUser();
        const u = await insertUser();
        const other = await insertUser();
        const e1 = await insertEvent({ createdBy: org.id, title: 'Alpha' });
        const e2 = await insertEvent({ createdBy: org.id, title: 'Beta' });
        const e3 = await insertEvent({ createdBy: org.id, title: 'Gamma' });
        await addRegistration(e2.id, other.id, 'WAITLISTED');
        const r1 = await addRegistration(e1.id, u.id, 'CONFIRMED');
        const r2 = await addRegistration(e2.id, u.id, 'WAITLISTED');
        const r3 = await addRegistration(e3.id, u.id, 'CANCELLED');
        const all = await get(`/admin/users/${u.id}/registrations`);
        expect(all.body).toMatchObject({ page: 1, pageSize: 20, total: 3 });
        expect(all.body.items.map((i: { id: string }) => i.id).sort()).toEqual([r1.id, r2.id, r3.id].sort());
        const waiting = await get(`/admin/users/${u.id}/registrations?status=WAITLISTED`);
        expect(waiting.body.items).toEqual([
          { id: r2.id, eventId: e2.id, eventTitle: 'Beta', status: 'WAITLISTED', position: 2, createdAt: expect.any(String) },
        ]);
        const confirmed = await get(`/admin/users/${u.id}/registrations?status=CONFIRMED`);
        expect(confirmed.body.items[0]).toEqual({ id: r1.id, eventId: e1.id, eventTitle: 'Alpha', status: 'CONFIRMED', createdAt: expect.any(String) });
        const page = await get(`/admin/users/${u.id}/registrations?pageSize=20&page=2`);
        expect(page.body).toMatchObject({ items: [], total: 3, page: 2 });
        expect((await get(`/admin/users/${u.id}/registrations?status=BAD`)).status).toBe(400);
        expect((await get(`/admin/users/${uuidv7()}/registrations`)).body.code).toBe('NOT_FOUND');
      });
    });

    describe('CSV export (small)', () => {
      const csv = (qs = '', as: TestUser = admin) =>
        t
          .http()
          .get(`/api/admin/users/export.csv${qs}`)
          .set('Authorization', bearer(as))
          .buffer(true)
          .parse((res, cb) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => cb(null, Buffer.concat(chunks).toString('utf8')));
          });

      it('happy: BOM, header row, escaped and formula-defused cells, last row #END,<rows>; an EXPORT audit row; email present', async () => {
        await insertUser({ name: '=SUM(1,2)', email: 'f@seats.test' });
        await insertUser({ name: 'He said "hi", ok', email: 'q@seats.test' });
        const res = await csv('?role=USER&sort=email:asc');
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
        expect(res.headers['cache-control']).toBe('no-store');
        const text = res.body as unknown as string;
        expect(text.startsWith('\uFEFFID,Name,Email,Role,Status,Created at\r\n')).toBe(true);
        const lines = text.split('\r\n');
        expect(lines[1]).toContain(`,"'=SUM(1,2)",f@seats.test,USER,ACTIVE,`);
        expect(lines[2]).toContain(',"He said ""hi"", ok",q@seats.test,USER,ACTIVE,');
        expect(lines.slice(-2)).toEqual(['#END,2', '']);
        const rows = await audits('EXPORT');
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ actorId: admin.id, targetType: 'users', targetId: null, after: { filters: { role: 'USER' }, sort: 'email:asc', lang: 'en' } });
      });

      it('deleted users print the localized label; the search text is not stored in the audit row', async () => {
        await insertUser({ status: 'DELETED', name: 'Deleted user', email: 'deleted+z@invalid' });
        const res = await csv('?status=DELETED&q=deleted&lang=en');
        expect((res.body as unknown as string).split('\r\n')[1]).toContain(',Deleted user,deleted+z@invalid,USER,DELETED,');
        expect((await audits('EXPORT'))[0].after).toMatchObject({ filters: { q: '<redacted>', status: 'DELETED' } });
      });

      it('negative: lang outside en | vi → 400; USER → 403; no export row is written for a refused request', async () => {
        expect((await csv('?lang=fr')).status).toBe(400);
        expect((await csv('', await insertUser())).status).toBe(403);
        expect(await audits('EXPORT')).toHaveLength(0);
      });

      it('the read pool has no idle-in-transaction timeout (connection option, R§13)', async () => {
        const orm = t.app.get<MikroORM>(ORM_READ);
        const options = (orm.config.get('driverOptions') as { connection?: { options?: string } }).connection?.options;
        expect(options).toContain('idle_in_transaction_session_timeout=0');
      });
    });
  });

  /** 50,000 + 1 rows: the 413 probe, a client paused for 7 s, a closed socket. */
  describe('CSV export (large)', () => {
    const TOTAL = 50_000;
    let port: number;

    beforeAll(async () => {
      t.hooks.reset();
      await resetDb();
      await flush();
      admin = await insertUser({ role: 'ADMIN', name: 'Root' });
      const em = await testEm();
      const now = new Date();
      for (let from = 0; from < TOTAL; from += 2500) {
        const rows = Array.from({ length: Math.min(2500, TOTAL - from) }, (_, i) => ({
          id: uuidv7(),
          name: `Bulk user number ${from + i} with a fairly long display name to make the file big enough`,
          email: `bulk-${from + i}-with-a-long-local-part-for-size@seats.test`,
          passwordHash: 'x',
          role: 'USER' as const,
          status: 'ACTIVE' as const,
          tokenVersion: 1,
          mustChangePassword: false,
          detailsVersion: 1,
          version: 1,
          createdAt: now,
          updatedAt: now,
        }));
        await em.insertMany(UserEntity, rows);
      }
      await t.app.listen(0);
      port = (t.app.getHttpServer().address() as { port: number }).port;
    }, 180_000);
    afterAll(async () => {
      t.hooks.reset();
      await resetDb();
    }, 60_000);

    /** A raw client: lets the test stop reading (pause) and close the socket. */
    const open = (qs: string) =>
      new Promise<{ res: http.IncomingMessage; req: http.ClientRequest }>((resolve, reject) => {
        const req = http.get({ port, path: `/api/admin/users/export.csv${qs}`, headers: { Authorization: bearer(admin) } }, (res) => resolve({ res, req }));
        req.on('error', reject);
      });
    const readAll = (res: http.IncomingMessage) =>
      new Promise<string>((resolve, reject) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        res.on('error', reject);
        res.on('aborted', () => reject(new Error('aborted')));
      });
    const poolUsed = () => {
      const orm = t.app.get<MikroORM>(ORM_READ);
      return (orm.em.getConnection() as unknown as { getKnex(): { client: { pool: { numUsed(): number } } } }).getKnex().client.pool.numUsed();
    };

    it('negative: 50,001 matching rows → 413 EXPORT_TOO_LARGE before any header; no EXPORT audit row', async () => {
      const res = await t.http().get('/api/admin/users/export.csv').set('Authorization', bearer(admin));
      expect([res.status, res.body.code]).toEqual([413, 'EXPORT_TOO_LARGE']);
      expect(res.headers['content-type']).toMatch(/json/);
      expect(await (await testEm()).count(AdminAuditEntity, { action: 'EXPORT' })).toBe(0);
    }, 60_000);

    it('a client paused for 7 s still gets the whole file; a second export meanwhile → 429 Retry-After 30; #END row = row count; EXPORT row exists', async () => {
      const { res } = await open('?role=USER&sort=email:asc');
      expect(res.statusCode).toBe(200);
      res.pause();
      await sleep(7000);
      const second = await t.http().get('/api/admin/users/export.csv?role=USER').set('Authorization', bearer(admin));
      expect([second.status, second.body.code, second.headers['retry-after']]).toEqual([429, 'RATE_LIMITED', '30']);
      res.resume();
      const text = await readAll(res);
      const lines = text.split('\r\n');
      expect(lines[lines.length - 2]).toBe(`#END,${TOTAL}`);
      expect(lines.length).toBe(TOTAL + 3);
      expect(await (await testEm()).count(AdminAuditEntity, { action: 'EXPORT' })).toBe(1);
    }, 90_000);

    it('a client closing the socket releases the connection and the export slot; the EXPORT row exists for the cut download', async () => {
      const before = await (await testEm()).count(AdminAuditEntity, { action: 'EXPORT' });
      const baseline = poolUsed();
      const { res, req } = await open('?role=USER');
      await new Promise((r) => res.once('data', r));
      res.pause();
      await sleep(300);
      expect(poolUsed()).toBeGreaterThan(baseline);
      req.destroy();
      const deadline = Date.now() + 5000;
      while (poolUsed() > baseline && Date.now() < deadline) await sleep(50);
      expect(poolUsed()).toBe(baseline);
      expect(await (await testEm()).count(AdminAuditEntity, { action: 'EXPORT' })).toBe(before + 1);
      const next = await t.http().get('/api/admin/users/export.csv?q=Root').set('Authorization', bearer(admin));
      expect(next.status).toBe(200);
    }, 60_000);
  });
});
