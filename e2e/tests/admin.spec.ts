import { readFileSync } from 'node:fs';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { adminEvent, adminUserId, apiToken, bearer, eventByTitle, t, toast, userPage } from '../support/app';
import { resetStack } from '../support/reset';

/** Admin CRUD, filters, pagination, bulk, export, two-tab 412 and the dropped sign-up response (T136). */
test.describe.configure({ mode: 'serial' });

const opened: BrowserContext[] = [];
let adminToken = '';
let admin: Page;

test.beforeAll(async ({ browser, request }) => {
  await resetStack();
  adminToken = await apiToken(request, 'admin');
  const signedIn = await userPage(browser, 'admin', '/admin/users');
  opened.push(signedIn.context);
  admin = signedIn.page;
});

test.afterAll(async () => {
  for (const c of opened) await c.close();
});

const usersTable = (p: Page) => p.getByRole('table', { name: t('admin.users.title') });
const eventsTable = (p: Page) => p.getByRole('table', { name: t('admin.events.title') });
const confirmDialog = (p: Page, title: string) => p.getByRole('dialog', { name: title });
const apply = (p: Page) => p.getByRole('button', { name: t('admin.filters.apply') }).click();

async function searchUsers(p: Page, q: string): Promise<void> {
  await p.goto('/admin/users');
  await p.getByLabel(t('admin.users.filters.q')).fill(q);
  await apply(p);
}

test('users: create through the drawer, then find it', async () => {
  await admin.goto('/admin/users');
  await admin.getByRole('button', { name: t('admin.users.new') }).click();
  const drawer = admin.getByRole('dialog', { name: t('admin.users.drawer.titleCreate') });
  await drawer.getByLabel(t('admin.users.drawer.name'), { exact: true }).fill('Frank Fixture');
  await drawer.getByLabel(t('admin.users.drawer.email'), { exact: true }).fill('frank@seats.test');
  await drawer.getByLabel(t('admin.users.drawer.temporaryPassword')).fill('Temp-Passw0rd!1');
  await drawer.getByRole('button', { name: t('admin.users.drawer.create') }).click();
  await expect(toast(admin, t('admin.users.done.create'))).toBeVisible();

  await searchUsers(admin, 'frank');
  await expect(usersTable(admin).locator('tbody tr')).toHaveCount(1);
  await expect(admin).toHaveURL(/q=frank/);
});

test('users: edit the name in the drawer', async () => {
  await searchUsers(admin, 'frank');
  await usersTable(admin).getByRole('link', { name: 'Frank Fixture' }).click();
  const drawer = admin.getByRole('dialog', { name: t('admin.users.drawer.titleEdit') });
  await drawer.getByLabel(t('admin.users.drawer.name'), { exact: true }).fill('Franklin Fixture');
  await drawer.getByRole('button', { name: t('admin.users.drawer.save') }).click();
  await expect(toast(admin, t('admin.saved'))).toBeVisible();
  await drawer.getByRole('button', { name: t('admin.drawer.close') }).click();
  await expect(usersTable(admin).getByRole('link', { name: 'Franklin Fixture' })).toBeVisible();
});

test('users: filters by role and status, clear filters, empty result', async () => {
  await admin.goto('/admin/users');
  await admin.getByLabel(t('admin.users.filters.role')).selectOption('ADMIN');
  await apply(admin);
  await expect(usersTable(admin).locator('tbody tr')).toHaveCount(1);
  await expect(usersTable(admin).getByRole('cell', { name: 'admin@seats.test' })).toBeVisible();
  await expect(admin).toHaveURL(/role=ADMIN/);

  await admin.getByRole('button', { name: t('admin.filters.clear') }).click();
  await expect(usersTable(admin).locator('tbody tr')).toHaveCount(8);

  await admin.getByLabel(t('admin.users.filters.status')).selectOption('DISABLED');
  await apply(admin);
  await expect(admin.getByText(t('admin.state.empty'))).toBeVisible();
});

test('users: pagination over 33 users', async ({ request }) => {
  for (let i = 1; i <= 25; i++) {
    const n = String(i).padStart(2, '0');
    const res = await request.post('/api/admin/users', {
      headers: { ...bearer(adminToken), 'idempotency-key': `e2e-page-user-${n}` },
      data: { name: `Page User ${n}`, email: `page${n}@seats.test`, role: 'USER', temporaryPassword: 'Temp-Passw0rd!1' },
    });
    expect(res.status()).toBe(201);
  }
  await admin.goto('/admin/users');
  await expect(admin.getByText(t('admin.table.pageInfo', { page: 1, pages: 2, total: 33 }))).toBeVisible();
  await expect(usersTable(admin).locator('tbody tr')).toHaveCount(20);
  await admin.getByRole('button', { name: t('admin.table.next') }).click();
  await expect(admin.getByText(t('admin.table.pageInfo', { page: 2, pages: 2, total: 33 }))).toBeVisible();
  await expect(usersTable(admin).locator('tbody tr')).toHaveCount(13);
  await admin.getByLabel(t('admin.table.pageSize')).selectOption('50');
  await expect(usersTable(admin).locator('tbody tr')).toHaveCount(33);
});

test('users: bulk disable then enable two rows', async () => {
  await searchUsers(admin, 'Page User 0');
  const rows = usersTable(admin).locator('tbody tr');
  await expect(rows).toHaveCount(9);
  await admin.getByRole('checkbox', { name: t('admin.table.selectRow', { name: 'Page User 01' }) }).check();
  await admin.getByRole('checkbox', { name: t('admin.table.selectRow', { name: 'Page User 02' }) }).check();
  const bulk = admin.getByRole('toolbar', { name: t('admin.bulk.label') });
  await bulk.getByRole('button', { name: t('admin.users.bulk.disable') }).click();
  await confirmDialog(admin, t('admin.users.confirm.disable.title', { count: 2 })).getByRole('button', { name: t('admin.users.confirm.disable.confirm'), exact: true }).click();
  await expect(toast(admin, t('admin.bulk.done', { count: 2 }))).toBeVisible();
  await expect(rows.filter({ hasText: 'Page User 01' })).toContainText(t('admin.users.status.DISABLED'));

  await admin.getByRole('checkbox', { name: t('admin.table.selectRow', { name: 'Page User 01' }) }).check();
  await admin.getByRole('checkbox', { name: t('admin.table.selectRow', { name: 'Page User 02' }) }).check();
  await bulk.getByRole('button', { name: t('admin.users.bulk.enable') }).click();
  await confirmDialog(admin, t('admin.users.confirm.enable.title', { count: 2 })).getByRole('button', { name: t('admin.users.confirm.enable.confirm'), exact: true }).click();
  await expect(toast(admin, t('admin.bulk.done', { count: 2 })).last()).toBeVisible();
  await expect(rows.filter({ hasText: 'Page User 01' })).toContainText(t('admin.users.status.ACTIVE'));
});

test('users: export the filtered list as CSV', async () => {
  await searchUsers(admin, 'Page User');
  const [download] = await Promise.all([admin.waitForEvent('download'), admin.getByRole('button', { name: t('admin.export.button') }).click()]);
  expect(download.suggestedFilename()).toMatch(/\.csv$/);
  const text = readFileSync((await download.path())!, 'utf8');
  expect(text).toContain('Page User 25');
  expect(text).not.toContain('admin@seats.test');
  expect(text.trim().split(/\r?\n/).pop()).toBe('#END,25');
  await expect(toast(admin, t('admin.export.done'))).toBeVisible();
});

test('users: delete one user in the drawer', async () => {
  await searchUsers(admin, 'Franklin');
  await usersTable(admin).getByRole('link', { name: 'Franklin Fixture' }).click();
  await admin.getByRole('dialog', { name: t('admin.users.drawer.titleEdit') }).getByRole('button', { name: t('admin.users.drawer.delete') }).click();
  await confirmDialog(admin, t('admin.users.confirm.delete.title', { count: 1 })).getByRole('button', { name: t('admin.users.confirm.delete.confirm'), exact: true }).click();
  await expect(toast(admin, t('admin.users.done.delete'))).toBeVisible();
  await searchUsers(admin, 'Franklin');
  await expect(admin.getByText(t('admin.state.empty'))).toBeVisible();
});

test('events: create, filter, edit, cancel, bulk cancel', async ({ request }) => {
  const organizerId = await adminUserId(request, adminToken, 'organizer@seats.test');
  const starts = new Date(Date.now() + 10 * 24 * 3600 * 1000);
  const local = `${starts.getFullYear()}-${String(starts.getMonth() + 1).padStart(2, '0')}-${String(starts.getDate()).padStart(2, '0')}T10:00`;
  for (const title of ['Fixture Alpha', 'Fixture Beta', 'Fixture Gamma']) {
    await admin.goto('/admin/events');
    await admin.getByRole('button', { name: t('admin.events.new') }).click();
    const drawer = admin.getByRole('dialog', { name: t('admin.events.drawer.titleCreate') });
    await drawer.getByLabel(t('admin.events.drawer.title'), { exact: true }).fill(title);
    await drawer.getByLabel(t('admin.events.drawer.startsAt')).fill(local);
    await drawer.getByLabel(t('admin.events.drawer.capacity'), { exact: true }).fill('2');
    await drawer.getByLabel(t('admin.events.drawer.organizerId')).fill(organizerId);
    await drawer.getByRole('button', { name: t('admin.events.drawer.create') }).click();
    await expect(toast(admin, t('admin.events.done.create'))).toBeVisible();
  }

  await admin.goto('/admin/events');
  await admin.getByLabel(t('admin.events.filters.q')).fill('Fixture');
  await apply(admin);
  await expect(eventsTable(admin).locator('tbody tr')).toHaveCount(3);

  await eventsTable(admin).getByRole('link', { name: 'Fixture Alpha' }).click();
  const drawer = admin.getByRole('dialog', { name: t('admin.events.drawer.titleEdit') });
  await drawer.getByLabel(t('admin.events.drawer.title'), { exact: true }).fill('Fixture Alpha 2');
  await drawer.getByRole('button', { name: t('admin.events.drawer.save') }).click();
  await expect(toast(admin, t('admin.saved'))).toBeVisible();
  await drawer.getByRole('button', { name: t('admin.events.drawer.cancel') }).click();
  await confirmDialog(admin, t('admin.events.confirm.cancel.title', { count: 1 })).getByRole('button', { name: t('admin.events.confirm.cancel.confirm'), exact: true }).click();
  await expect(toast(admin, t('admin.events.done.cancel'))).toBeVisible();
  await drawer.getByRole('button', { name: t('admin.drawer.close') }).click();

  await admin.getByLabel(t('admin.events.filters.status')).selectOption('cancelled');
  await apply(admin);
  await expect(eventsTable(admin).locator('tbody tr')).toHaveCount(1);

  await admin.getByRole('button', { name: t('admin.filters.clear') }).click();
  await admin.getByLabel(t('admin.events.filters.q')).fill('Fixture B');
  await apply(admin);
  await admin.getByRole('checkbox', { name: t('admin.table.selectRow', { name: 'Fixture Beta' }) }).check();
  await admin.getByRole('toolbar', { name: t('admin.bulk.label') }).getByRole('button', { name: t('admin.events.bulk.cancel') }).click();
  await confirmDialog(admin, t('admin.events.confirm.cancel.title', { count: 1 })).getByRole('button', { name: t('admin.events.confirm.cancel.confirm'), exact: true }).click();
  await expect(toast(admin, t('admin.bulk.done', { count: 1 })).last()).toBeVisible();
  expect((await adminEvent(request, adminToken, 'Fixture Gamma')).id).toBeTruthy();
});

test('events: remove an attendee and the waitlist is promoted', async ({ request }) => {
  const intro = await adminEvent(request, adminToken, 'Intro to TypeScript');
  await admin.goto(`/admin/events/${intro.id}`);
  const drawer = admin.getByRole('dialog', { name: t('admin.events.drawer.titleEdit') });
  await drawer.getByRole('button', { name: t('admin.registrations.remove.label', { name: 'Alice' }) }).click();
  await confirmDialog(admin, t('admin.registrations.confirm.remove.title', { count: 1 })).getByRole('button', { name: t('admin.registrations.confirm.remove.confirm'), exact: true }).click();
  await expect(toast(admin, t('admin.registrations.done.removePromoted'))).toBeVisible();
  await expect(drawer.getByRole('row', { name: /Erin/ })).toContainText(t('admin.registrations.status.CONFIRMED'));
});

test('two tabs on one user form: the second save shows the conflict banner (412)', async ({ browser }) => {
  const { context, page: first } = await userPage(browser, 'admin', '/admin/users');
  opened.push(context);
  await first.getByLabel(t('admin.users.filters.q')).fill('Page User 03');
  await apply(first);
  await usersTable(first).getByRole('link', { name: 'Page User 03' }).click();
  const url = first.url();
  const second = await context.newPage();
  await second.goto(url);
  for (const [p, name] of [[first, 'Page User 03 first'], [second, 'Page User 03 second']] as const) {
    const d = p.getByRole('dialog', { name: t('admin.users.drawer.titleEdit') });
    await expect(d).toBeVisible();
    await d.getByLabel(t('admin.users.drawer.name'), { exact: true }).fill(name);
  }
  await first.getByRole('button', { name: t('admin.users.drawer.save') }).click();
  await expect(toast(first, t('admin.saved'))).toBeVisible();
  await second.getByRole('button', { name: t('admin.users.drawer.save') }).click();
  await expect(second.getByText(t('admin.conflict.banner'))).toBeVisible();
});

test('a dropped sign-up response (502) is retried with the same key: exactly one registration', async ({ browser, request }) => {
  const demo = await eventByTitle(request, 'Product Demo Night');
  const armed = await request.post('/api/test/faults', { data: { route: 'signup', times: 1 } });
  expect(armed.status()).toBe(201);
  const { context, page } = await userPage(browser, 'carol', `/events/${demo.id}`);
  opened.push(context);
  const statuses: number[] = [];
  page.on('response', (r) => {
    if (r.url().endsWith(`/api/events/${demo.id}/registrations`) && r.request().method() === 'POST') statuses.push(r.status());
  });
  await page.getByRole('button', { name: t('events.signUp.submit') }).click();
  await expect(toast(page, t('events.signUp.confirmed'))).toBeVisible({ timeout: 20_000 });
  expect(statuses[0]).toBe(502);
  expect(statuses.length).toBeGreaterThanOrEqual(2);
  expect(statuses.at(-1)).toBeLessThan(300);

  const list = await request.get(`/api/admin/events/${demo.id}/registrations?q=carol`, { headers: bearer(adminToken) });
  const body = (await list.json()) as { total: number; items: Array<{ email: string; status: string }> };
  expect(body.total).toBe(1);
  expect(body.items[0]).toMatchObject({ email: 'carol@seats.test', status: 'CONFIRMED' });
});
