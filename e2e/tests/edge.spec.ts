import { expect, test } from '@playwright/test';
import { eventByTitle, PASSWORD, t, toast, userPage } from '../support/app';
import { resetStack } from '../support/reset';

/** Lockout through nginx, security headers, the 429 toast, the not-found page, oversized bodies (T139). */
test.beforeAll(async () => {
  await resetStack();
});

const HEADERS = {
  'content-security-policy': "default-src 'self'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
  'x-frame-options': 'DENY',
};

test('6 wrong logins from 6 spoofed client addresses: the 6th is 429 TOO_MANY_ATTEMPTS, through nginx', async ({ request, page }) => {
  const address = `throwaway-${Date.now()}@seats.test`;
  const created = await request.post('/api/auth/register', { data: { name: 'Throw Away', email: address, password: PASSWORD } });
  expect(created.status()).toBe(201);

  const statuses: number[] = [];
  let last: { status: number; retryAfter: string | undefined; body: { code: string; params: { retryAfter?: number } } } | undefined;
  for (let i = 1; i <= 6; i++) {
    // nginx overwrites X-Forwarded-For with the real peer, so a spoofed value must not give the client a fresh counter.
    const res = await request.post('/api/auth/login', {
      headers: { 'x-forwarded-for': `203.0.113.${i}` },
      data: { email: address, password: 'definitely-wrong-1' },
    });
    statuses.push(res.status());
    last = { status: res.status(), retryAfter: res.headers()['retry-after'], body: await res.json() };
  }
  expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
  expect(last!.body.code).toBe('TOO_MANY_ATTEMPTS');
  expect(Number(last!.retryAfter)).toBeGreaterThan(0);

  // A correct password is refused while locked (R§10), and the form shows the localized text in whole minutes.
  const correct = await request.post('/api/auth/login', { headers: { 'x-forwarded-for': '203.0.113.99' }, data: { email: address, password: PASSWORD } });
  expect(correct.status()).toBe(429);
  const minutes = Math.max(1, Math.ceil(Number(correct.headers()['retry-after']) / 60));
  await page.goto('/login');
  await page.getByLabel(t('common.auth.email')).fill(address);
  await page.getByLabel(t('common.auth.password')).fill(PASSWORD);
  await page.getByRole('button', { name: t('common.signIn') }).click();
  await expect(page.getByRole('alert')).toHaveText(t('errors.TOO_MANY_ATTEMPTS', { minutes }));
});

test('security headers on the page, an API answer and an nginx-made error', async ({ request }) => {
  const page = await request.get('/');
  const api = await request.get('/api/health');
  const tooBig = await request.post('/api/auth/login', { data: 'x'.repeat(200_000), headers: { 'content-type': 'application/json' } });
  for (const res of [page, api, tooBig]) {
    const h = res.headers();
    for (const [name, value] of Object.entries(HEADERS)) expect(h[name], `${res.url()} ${name}`).toBe(value);
    expect(h['server']).toBe('nginx');
  }
});

test('a 429 shows its Retry-After seconds in the toast', async ({ browser, request }) => {
  const demo = await eventByTitle(request, 'Product Demo Night');
  const { context, page } = await userPage(browser, 'dave', `/events/${demo.id}`);
  try {
    await page.route(`**/api/events/${demo.id}/registrations`, (route) =>
      route.fulfill({
        status: 429,
        headers: { 'content-type': 'application/json', 'retry-after': '7' },
        body: JSON.stringify({ code: 'RATE_LIMITED', message: 'rate limited', params: { retryAfter: 7 }, requestId: 'e2e' }),
      }),
    );
    await page.getByRole('button', { name: t('events.signUp.submit') }).click();
    await expect(toast(page, t('errors.RATE_LIMITED', { retryAfter: 7 }))).toBeVisible();
  } finally {
    await context.close();
  }
});

test('an unknown page and a malformed event id show the not-found page', async ({ page }) => {
  for (const path of ['/no/such/page', '/events/not-a-uuid']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { name: t('common.notFound.title') })).toBeVisible();
    await expect(page.getByRole('link', { name: t('common.notFound.home') })).toBeVisible();
  }
});

test('a body over the limit is refused as JSON PAYLOAD_TOO_LARGE', async ({ request }) => {
  // 200 kB: refused by nginx (client_max_body_size 128k) with the error page body of web/errors/413.json.
  const nginx = await request.post('/api/auth/login', { data: 'x'.repeat(200_000), headers: { 'content-type': 'application/json' } });
  expect(nginx.status()).toBe(413);
  expect(nginx.headers()['content-type']).toContain('application/json');
  expect(((await nginx.json()) as { code: string }).code).toBe('PAYLOAD_TOO_LARGE');
  expect(nginx.headers()['retry-after']).toBe('1');

  // 110 kB: passes nginx, refused by the app's own 100 kB limit with the same code.
  const app = await request.post('/api/auth/login', {
    data: JSON.stringify({ email: 'a@seats.test', password: 'x'.repeat(110_000) }),
    headers: { 'content-type': 'application/json' },
  });
  expect(app.status()).toBe(413);
  expect(((await app.json()) as { code: string }).code).toBe('PAYLOAD_TOO_LARGE');
});
