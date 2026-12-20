import { signToken } from '../support/auth';
import { createTestApp, TestApp } from '../support/create-test-app';
import { resetDb } from '../support/db';
import { addRegistration, insertEvent, insertUser, TestUser } from '../support/factories';
import { flush } from '../support/redis';

/** T131: CSV headers and the deleted-user label follow `?lang` (US12, contracts/api.md §Lists; default `en`, unknown → 400 VALIDATION_FAILED). */
describe('CSV locale (US12)', () => {
  let t: TestApp;
  let admin: TestUser;
  const csv = (path: string) =>
    t
      .http()
      .get(`/api${path}`)
      .set('Authorization', `Bearer ${signToken(admin)}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks).toString('utf8')));
      });
  const lines = (res: { body: unknown }) => (res.body as string).split('\r\n');

  beforeAll(async () => {
    t = await createTestApp({ auth: 'jwt', relay: false, scheduler: false });
  });
  beforeEach(async () => {
    await resetDb();
    t.hooks.reset();
    await flush();
    admin = await insertUser({ role: 'ADMIN' });
  });
  afterAll(async () => {
    await t?.close();
  });

  const VI = {
    users: '\uFEFFID,Tên,Email,Vai trò,Trạng thái,Ngày tạo',
    events: '\uFEFFID,Tiêu đề,Bắt đầu lúc,Sức chứa,Đã xác nhận,Danh sách chờ,Trạng thái,Người tổ chức,Tỷ lệ lấp đầy',
    registrations: '\uFEFFID,ID người dùng,Tên,Email,Trạng thái,Ngày tạo',
  };

  it('happy: ?lang=vi prints the Vietnamese header row on all three exports; the row count line is unchanged', async () => {
    const ev = await insertEvent({ createdBy: admin.id, capacity: 1 });
    const users = await csv('/admin/users/export.csv?lang=vi');
    expect(users.status).toBe(200);
    expect(lines(users)[0]).toBe(VI.users);
    expect(lines(users).slice(-2)).toEqual(['#END,1', '']);
    expect(lines(await csv('/admin/events/export.csv?lang=vi'))[0]).toBe(VI.events);
    expect(lines(await csv(`/admin/events/${ev.id}/registrations/export.csv?lang=vi`))[0]).toBe(VI.registrations);
  });

  it('default: no lang, empty lang and lang=en print the English headers', async () => {
    const en = '\uFEFFID,Name,Email,Role,Status,Created at';
    expect(lines(await csv('/admin/users/export.csv'))[0]).toBe(en);
    expect(lines(await csv('/admin/users/export.csv?lang='))[0]).toBe(en);
    expect(lines(await csv('/admin/users/export.csv?lang=en'))[0]).toBe(en);
  });

  it('edge: a deleted user prints "Người dùng đã xóa" in vi and "Deleted user" in en (users and registrations exports)', async () => {
    const gone = await insertUser({ status: 'DELETED', name: 'Deleted user', email: 'deleted+v@invalid' });
    const ev = await insertEvent({ createdBy: admin.id, capacity: 1 });
    await addRegistration(ev.id, gone.id, 'CONFIRMED');
    const usersVi = lines(await csv('/admin/users/export.csv?status=DELETED&lang=vi'));
    expect(usersVi[1]).toContain(',Người dùng đã xóa,deleted+v@invalid,USER,DELETED,');
    const regsVi = lines(await csv(`/admin/events/${ev.id}/registrations/export.csv?lang=vi`));
    expect(regsVi[1]).toContain(',Người dùng đã xóa,deleted+v@invalid,CONFIRMED,');
    const regsEn = lines(await csv(`/admin/events/${ev.id}/registrations/export.csv`));
    expect(regsEn[1]).toContain(',Deleted user,deleted+v@invalid,CONFIRMED,');
  });

  it('edge: a live user keeps the stored name in vi', async () => {
    await insertUser({ name: 'Lan', email: 'lan@seats.test' });
    const res = lines(await csv('/admin/users/export.csv?role=USER&lang=vi'));
    expect(res[1]).toContain(',Lan,lan@seats.test,USER,ACTIVE,');
  });

  it.each(['/admin/users/export.csv', '/admin/events/export.csv'])('validation: unknown lang on %s → 400 VALIDATION_FAILED, no file', async (path) => {
    for (const lang of ['fr', 'VI', 'vi-VN']) {
      const res = await t.http().get(`/api${path}?lang=${lang}`).set('Authorization', `Bearer ${signToken(admin)}`);
      expect(res.status).toBe(400);
      expect(res.body.error?.code ?? res.body.code).toBe('VALIDATION_FAILED');
    }
  });

  it('the language field: PATCH /me/preferences {preferredLocale:"vi"} is returned by GET /me', async () => {
    const u = await insertUser({ preferredLocale: 'en' });
    const auth = `Bearer ${signToken(u)}`;
    expect((await t.http().patch('/api/me/preferences').set('Authorization', auth).send({ preferredLocale: 'vi' })).status).toBe(200);
    expect((await t.http().get('/api/me').set('Authorization', auth)).body.preferredLocale).toBe('vi');
  });
});
