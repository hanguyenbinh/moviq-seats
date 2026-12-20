import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { t, toast, userPage } from '../support/app';
import { resetStack } from '../support/reset';

/** SC-006: find a user and disable them in under 30 s; export a 2,000-row filtered list in under 5 s (T138). */
test.describe.configure({ mode: 'serial' });
test.setTimeout(90_000);

const root = join(__dirname, '..', '..');
const compose = ['compose', '-f', join(root, 'docker-compose.yml'), '-f', join(root, 'docker-compose.e2e.yml')];

let context: BrowserContext;
let admin: Page;

test.beforeAll(async ({ browser }) => {
  await resetStack();
  const sql = readFileSync(join(__dirname, '..', 'fixtures', '2000-users.sql'));
  execFileSync('docker', [...compose, 'exec', '-T', 'db', 'psql', '-U', 'seats', '-d', 'seats', '-v', 'ON_ERROR_STOP=1'], {
    cwd: root,
    input: sql,
    stdio: ['pipe', 'inherit', 'inherit'],
  });
  const signedIn = await userPage(browser, 'admin', '/admin/users');
  context = signedIn.context;
  admin = signedIn.page;
});

test.afterAll(async () => {
  await context.close();
});

test('find a user by email and disable them in under 30 s', async () => {
  const started = Date.now();
  await admin.goto('/admin/users');
  await admin.getByLabel(t('admin.users.filters.q')).fill('bulk1234@bulk.test');
  await admin.getByRole('button', { name: t('admin.filters.apply') }).click();
  const table = admin.getByRole('table', { name: t('admin.users.title') });
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await table.getByRole('link', { name: 'Bulk User 1234' }).click();
  await admin.getByRole('dialog', { name: t('admin.users.drawer.titleEdit') }).getByRole('button', { name: t('admin.users.drawer.disable') }).click();
  await admin.getByRole('dialog', { name: t('admin.users.confirm.disable.title', { count: 1 }) }).getByRole('button', { name: t('admin.users.confirm.disable.confirm'), exact: true }).click();
  await expect(toast(admin, t('admin.users.done.disable'))).toBeVisible();
  const elapsed = Date.now() - started;
  console.log(`find + disable: ${elapsed} ms`);
  expect(elapsed).toBeLessThan(30_000);
});

test('CSV of a 2,000-row filtered list in under 5 s', async () => {
  await admin.goto('/admin/users');
  await admin.getByLabel(t('admin.users.filters.q')).fill('@bulk.test');
  await admin.getByLabel(t('admin.users.filters.role')).selectOption('USER');
  await admin.getByLabel(t('admin.users.filters.status')).selectOption('ACTIVE');
  await admin.getByRole('button', { name: t('admin.filters.apply') }).click();
  // 2,000 users, one of them disabled by the test above.
  await expect(admin.getByText(t('admin.table.pageInfo', { page: 1, pages: 100, total: 1999 }))).toBeVisible();

  const started = Date.now();
  const [download] = await Promise.all([admin.waitForEvent('download'), admin.getByRole('button', { name: t('admin.export.button') }).click()]);
  const text = readFileSync((await download.path())!, 'utf8');
  const elapsed = Date.now() - started;
  console.log(`CSV export of 1999 rows: ${elapsed} ms`);
  expect(elapsed).toBeLessThan(5_000);
  expect(text.trim().split(/\r?\n/).pop()).toBe('#END,1999');
});
