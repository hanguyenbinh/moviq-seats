import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { adminEvent, adminUserId, apiToken, eventByTitle, login, PASSWORD, t, toast } from '../support/app';
import { resetStack } from '../support/reset';

/** WCAG 2.1 A/AA on every web route, keyboard-only flows and visible focus (T137, FR-047). */
test.describe.configure({ mode: 'serial' });

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

let introId = '';
let userId = '';

test.beforeAll(async ({ request }) => {
  await resetStack();
  introId = (await eventByTitle(request, 'Intro to TypeScript')).id;
  const token = await apiToken(request, 'admin');
  userId = await adminUserId(request, token, 'alice@seats.test');
  expect((await adminEvent(request, token, 'Intro to TypeScript')).id).toBe(introId);
});

async function expectNoViolations(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.locator('h1').first()).toBeVisible();
  const result = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const summary = result.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => n.target.join(' ')) }));
  expect(summary, `axe violations on ${path}`).toEqual([]);
}

test('public routes: 0 violations', async ({ page }) => {
  for (const path of ['/', '/login', '/register', `/events/${introId}`, '/this-page-does-not-exist']) {
    await expectNoViolations(page, path);
  }
});

test('signed-in user routes: 0 violations', async ({ page }) => {
  await login(page, 'organizer');
  for (const path of ['/', '/events/new', `/events/${introId}`, `/events/${introId}/manage`, '/notifications', '/account']) {
    await expectNoViolations(page, path);
  }
});

test('admin routes: 0 violations', async ({ page }) => {
  await login(page, 'admin');
  for (const path of ['/admin', '/admin/users', `/admin/users/${userId}`, '/admin/events', `/admin/events/${introId}`, '/admin/messages', '/admin/audit', '/account']) {
    await expectNoViolations(page, path);
  }
  // Open overlays too: the confirm dialog on top of the drawer.
  await page.goto(`/admin/users/${userId}`);
  await page.getByRole('dialog', { name: t('admin.users.drawer.titleEdit') }).getByRole('button', { name: t('admin.users.drawer.disable') }).click();
  await expect(page.getByRole('dialog', { name: t('admin.users.confirm.disable.title', { count: 1 }) })).toBeVisible();
  const result = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  expect(result.violations.map((v) => v.id)).toEqual([]);
});

/** Presses Tab until `target` has focus (at most `max` presses) and asserts the focus is visible. */
async function tabTo(page: Page, target: Locator, max = 80): Promise<void> {
  const handle = target.first();
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    if (await handle.evaluate((el) => el === document.activeElement).catch(() => false)) {
      await expectVisibleFocus(page);
      return;
    }
  }
  throw new Error(`keyboard focus never reached ${String(target)} in ${max} Tab presses`);
}

/** The focused element shows an outline or a box shadow that is not "none" (FR-047). */
async function expectVisibleFocus(page: Page): Promise<void> {
  const style = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    const cs = getComputedStyle(el);
    return {
      tag: el.tagName,
      focusVisible: el.matches(':focus-visible'),
      outline: cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0,
      shadow: cs.boxShadow !== 'none',
    };
  });
  expect(style.focusVisible, `${style.tag} matches :focus-visible`).toBe(true);
  expect(style.outline || style.shadow, `${style.tag} has a visible focus indicator`).toBe(true);
}

test('keyboard only: create an account, sign up to an event', async ({ page }) => {
  await page.goto('/register');
  await expect(page.getByRole('heading', { level: 1, name: t('common.auth.registerTitle') })).toBeVisible();
  await tabTo(page, page.getByLabel(t('common.auth.name')));
  await page.keyboard.type('Keyboard Kim');
  await tabTo(page, page.getByLabel(t('common.auth.email')));
  await page.keyboard.type('kim@seats.test');
  await tabTo(page, page.getByLabel(t('common.auth.password')));
  await page.keyboard.type(PASSWORD);
  await tabTo(page, page.getByRole('button', { name: t('common.auth.register') }));
  await page.keyboard.press('Enter');
  await expect(page).not.toHaveURL(/\/register/);

  await page.goto('/');
  await tabTo(page, page.getByRole('link', { name: 'Product Demo Night', exact: true }));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Product Demo Night' })).toBeVisible();
  await tabTo(page, page.getByRole('button', { name: t('events.signUp.submit') }));
  await page.keyboard.press('Enter');
  await expect(toast(page, t('events.signUp.confirmed'))).toBeVisible();
});

test('keyboard only: an admin finds a user and disables them', async ({ page }) => {
  await login(page, 'admin', '/admin/users');
  await tabTo(page, page.getByLabel(t('admin.users.filters.q')));
  await page.keyboard.type('kim@seats.test');
  await tabTo(page, page.getByRole('button', { name: t('admin.filters.apply') }));
  await page.keyboard.press('Enter');
  const link = page.getByRole('table', { name: t('admin.users.title') }).getByRole('link', { name: 'Keyboard Kim' });
  await expect(link).toBeVisible();
  await tabTo(page, link);
  await page.keyboard.press('Enter');
  const drawer = page.getByRole('dialog', { name: t('admin.users.drawer.titleEdit') });
  await expect(drawer).toBeVisible();
  await tabTo(page, drawer.getByRole('button', { name: t('admin.users.drawer.disable') }));
  await page.keyboard.press('Enter');
  const confirm = page.getByRole('dialog', { name: t('admin.users.confirm.disable.title', { count: 1 }) });
  await expect(confirm).toBeVisible();
  await tabTo(page, confirm.getByRole('button', { name: t('admin.users.confirm.disable.confirm'), exact: true }), 10);
  await page.keyboard.press('Enter');
  await expect(toast(page, t('admin.users.done.disable'))).toBeVisible();
});
