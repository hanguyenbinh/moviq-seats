import { signToken } from '../support/auth';
import { createTestApp, TestApp } from '../support/create-test-app';
import { resetDb } from '../support/db';
import { insertEvent, insertUser, TestUser } from '../support/factories';
import { flush } from '../support/redis';

/** Events list sorted by `fillRate` with equal rates: `id` is the tie-break in both directions (contracts/api.md §Lists). */
describe('admin events fillRate ties', () => {
  let t: TestApp;
  let admin: TestUser;
  beforeAll(async () => {
    t = await createTestApp({ auth: 'jwt', relay: false, scheduler: false });
  });
  afterAll(async () => t?.close());
  beforeEach(async () => {
    await resetDb();
    await flush();
    admin = await insertUser({ role: 'ADMIN' });
  });

  it('edge: equal fill rates are ordered by id ascending, whatever the sort direction', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await insertEvent({ createdBy: admin.id, capacity: 4 })).id);
    const sorted = [...ids].sort();
    for (const dir of ['asc', 'desc']) {
      const res = await t.http().get(`/api/admin/events?sort=fillRate:${dir}`).set('Authorization', `Bearer ${signToken(admin)}`);
      expect(res.body.items.map((e: { id: string }) => e.id)).toEqual(sorted);
    }
  });
});
