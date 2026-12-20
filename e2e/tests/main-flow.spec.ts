import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { adminEvent, apiToken, bearer, eventByTitle, lang, t, toast, userPage } from '../support/app';
import { resetStack } from '../support/reset';

/** Quickstart checks 1–7 on a fresh seed, in the run language (T135). Steps depend on each other, so they run in order. */
test.describe.configure({ mode: 'serial' });

const INTRO = 'Intro to TypeScript';
const DEMO = 'Product Demo Night';
const STANDUP = 'Morning Standup';

let introId = '';
let standupId = '';
const opened: BrowserContext[] = [];

test.beforeAll(async ({ request }) => {
  await resetStack();
  introId = (await eventByTitle(request, INTRO)).id;
  standupId = (await adminEvent(request, await apiToken(request, 'admin'), STANDUP)).id;
});

test.afterAll(async () => {
  for (const c of opened) await c.close();
});

const seatsLeft = (n: number): string => t('events.page.seatsLeft', { count: n });

async function signedIn(browser: Parameters<typeof userPage>[0], name: string, returnTo?: string): Promise<Page> {
  const { context, page } = await userPage(browser, name, returnTo);
  opened.push(context);
  return page;
}

test('1. home lists the open events and hides the started one', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: t('events.list.title') })).toBeVisible();
  const intro = page.getByRole('listitem').filter({ has: page.getByRole('link', { name: INTRO, exact: true }) });
  await expect(intro).toContainText(seatsLeft(0));
  await expect(page.getByRole('listitem').filter({ has: page.getByRole('link', { name: DEMO, exact: true }) })).toContainText(seatsLeft(20));
  await expect(page.getByRole('link', { name: STANDUP })).toHaveCount(0);

  // The waitlist count is on the event page: erin is the first one waiting.
  await page.getByRole('link', { name: INTRO, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: INTRO })).toBeVisible();
  await expect(page.locator('ol li').filter({ hasText: 'Erin' })).toHaveAttribute('value', '1');
  await expect(page.locator('ul li')).toHaveText(['Alice', 'Bob', 'Dave']);
});

test('2. carol signs up to a full event: waitlist #2 and a notification', async ({ browser }) => {
  const page = await signedIn(browser, 'carol', `/events/${introId}`);
  await page.getByRole('button', { name: t('events.signUp.submit') }).click();
  await expect(toast(page, t('events.signUp.waitlisted', { position: 2 }))).toBeVisible();
  await expect(page.locator('main').getByText(t('events.page.myWaitlisted', { position: 2 }), { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: t('notifications.bell', { count: 1 }) })).toBeVisible({ timeout: 20_000 });
  await page.goto('/notifications');
  await expect(page.getByText(t('notifications.waitlisted', { eventTitle: INTRO, position: 2 }))).toBeVisible();
});

test('3. alice cancels: erin is confirmed, carol is #1, erin is told', async ({ browser }) => {
  const alice = await signedIn(browser, 'alice', `/events/${introId}`);
  await alice.getByRole('button', { name: t('events.cancel.open') }).click();
  await alice.getByRole('dialog').getByRole('button', { name: t('events.cancel.confirm') }).click();
  await expect(toast(alice, t('events.cancel.donePromoted', { name: 'Erin' }))).toBeVisible();

  const erin = await signedIn(browser, 'erin', `/events/${introId}`);
  await expect(erin.locator('main').getByText(t('events.page.myConfirmed'), { exact: true })).toBeVisible();
  await erin.goto('/notifications');
  const promoted = t('notifications.promoted', { eventTitle: INTRO }).split('{startsAt}')[0];
  await expect(erin.getByText(promoted)).toBeVisible({ timeout: 20_000 });

  const carol = await signedIn(browser, 'carol', `/events/${introId}`);
  await expect(carol.locator('main').getByText(t('events.page.myWaitlisted', { position: 1 }), { exact: true })).toBeVisible();
});

test('4. language switch changes texts and dates; a started event refuses a cancel', async ({ browser, request }) => {
  const page = await signedIn(browser, 'alice', `/events/${standupId}`);
  const startsAt = page.locator('article.event-page p').first();
  await expect(page.locator('main').getByText(t('events.page.started'), { exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', lang);
  const before = await startsAt.innerText();

  await page.getByTestId('language-switcher').selectOption('vi');
  await expect(page.locator('html')).toHaveAttribute('lang', 'vi');
  await expect(page.getByRole('heading', { level: 2, name: t('events.page.attendees', {}, 'vi') })).toBeVisible();
  await expect(page.locator('main').getByText(t('events.page.started', {}, 'vi'), { exact: true })).toBeVisible();
  if (lang === 'en') expect(await startsAt.innerText()).not.toBe(before);

  // The page hides the cancel button of a started event; the API answers EVENT_STARTED, which the web shows in Vietnamese.
  const aliceToken = await apiToken(request, 'alice');
  const res = await request.delete(`/api/events/${standupId}/registrations/me`, { headers: { ...bearer(aliceToken), 'idempotency-key': 'e2e-started-cancel' } });
  expect(res.status()).toBe(409);
  expect(((await res.json()) as { code: string }).code).toBe('EVENT_STARTED');
  expect(t('errors.EVENT_STARTED', {}, 'vi')).toBe(t('events.page.started', {}, 'vi'));

  await page.getByTestId('language-switcher').selectOption(lang);
  await expect(page.locator('html')).toHaveAttribute('lang', lang);
});

test('5. admin raises capacity 3 → 5: carol is promoted and the audit log shows it', async ({ browser, request }) => {
  const page = await signedIn(browser, 'admin', `/admin/events/${introId}`);
  const drawer = page.getByRole('dialog', { name: t('admin.events.drawer.titleEdit') });
  await drawer.getByLabel(t('admin.events.drawer.capacity'), { exact: true }).fill('5');
  await drawer.getByRole('button', { name: t('admin.events.drawer.save') }).click();
  await expect(toast(page, t('admin.events.done.promoted', { names: 'Carol' }))).toBeVisible();

  const carol = await signedIn(browser, 'carol', `/events/${introId}`);
  await expect(carol.locator('main').getByText(t('events.page.myConfirmed'), { exact: true })).toBeVisible();

  const token = await apiToken(request, 'admin');
  const audit = await request.get(`/api/admin/audit?targetId=${introId}`, { headers: bearer(token) });
  const items = ((await audit.json()) as { items: Array<{ action: string; targetId: string; after: { capacity?: number } | null }> }).items;
  expect(items.some((i) => i.targetId === introId && i.after?.capacity === 5)).toBe(true);
  await page.goto('/admin/audit');
  await expect(page.getByRole('table', { name: t('admin.audit.title') }).getByRole('row')).not.toHaveCount(1);
});

test('6. admin disables bob: his next request logs him out', async ({ browser }) => {
  const bob = await signedIn(browser, 'bob', '/notifications');
  await expect(bob).toHaveURL(/\/notifications$/);

  const admin = await signedIn(browser, 'admin', '/admin/users');
  await admin.getByLabel(t('admin.users.filters.role')).selectOption('USER');
  await admin.getByLabel(t('admin.users.filters.q')).fill('bob');
  await admin.getByRole('button', { name: t('admin.filters.apply') }).click();
  const rows = admin.getByRole('table', { name: t('admin.users.title') }).locator('tbody tr');
  await expect(rows).toHaveCount(1);
  await rows.getByRole('link', { name: 'Bob', exact: true }).click();
  const drawer = admin.getByRole('dialog', { name: t('admin.users.drawer.titleEdit') });
  await drawer.getByRole('button', { name: t('admin.users.drawer.disable') }).click();
  await admin.getByRole('dialog', { name: t('admin.users.confirm.disable.title', { count: 1 }) }).getByRole('button', { name: t('admin.users.confirm.disable.confirm'), exact: true }).click();
  await expect(toast(admin, t('admin.users.done.disable'))).toBeVisible();

  await bob.goto('/notifications');
  await expect(bob).toHaveURL(/\/login/);
});

test('7. two tabs on one event form: the second save shows "changed by someone else"', async ({ browser }) => {
  const { context, page: first } = await userPage(browser, 'admin', `/admin/events/${introId}`);
  opened.push(context);
  const second = await context.newPage();
  await second.goto(`/admin/events/${introId}`);
  for (const [p, title] of [[first, 'Intro to TypeScript (a)'], [second, 'Intro to TypeScript (b)']] as const) {
    await expect(p.getByRole('dialog', { name: t('admin.events.drawer.titleEdit') })).toBeVisible();
    await p.getByRole('dialog').getByLabel(t('admin.events.drawer.title'), { exact: true }).fill(title);
  }
  await first.getByRole('button', { name: t('admin.events.drawer.save') }).click();
  await expect(toast(first, t('admin.saved'))).toBeVisible();
  await second.getByRole('button', { name: t('admin.events.drawer.save') }).click();
  await expect(second.getByText(t('admin.conflict.banner'))).toBeVisible();
});
