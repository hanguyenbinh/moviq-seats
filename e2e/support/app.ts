import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test';

export type Lang = 'en' | 'vi';
export const lang: Lang = process.env.E2E_LANG === 'vi' ? 'vi' : 'en';

const catalogRoot = join(__dirname, '..', '..', 'web', 'src', 'i18n');
const catalogs: Record<string, unknown> = {};
for (const l of ['en', 'vi'] as const) {
  for (const ns of ['common', 'events', 'admin', 'errors', 'validation', 'notifications']) {
    catalogs[`${l}/${ns}`] = JSON.parse(readFileSync(join(catalogRoot, l, `${ns}.json`), 'utf8'));
  }
}

/** Index of the `}` that closes the `{` at `open`. */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return i;
  }
  throw new Error(`unbalanced braces in: ${text}`);
}

/** Renders the ICU subset the catalogs use: `{x}`, `{x, number}`, `{x, plural, =0 {..} one {..} other {..}}` (`#` = value). */
function render(text: string, params: Record<string, string | number>, language: Lang): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '{') {
      out += text[i];
      continue;
    }
    const end = closing(text, i);
    const inner = text.slice(i + 1, end);
    const [name, kind] = inner.split(',').map((x) => x.trim());
    if (!(name in params)) {
      out += text.slice(i, end + 1); // left as is: the caller cuts the text there
    } else if (kind === 'plural') {
      const n = Number(params[name]);
      const body = inner.slice(inner.indexOf('plural') + 'plural'.length);
      const cases = new Map<string, string>();
      for (let j = 0; j < body.length; j++) {
        const m = /^\s*(=\d+|\w+)\s*\{/.exec(body.slice(j));
        if (!m) continue;
        const open = j + m[0].length - 1;
        const close = closing(body, open);
        cases.set(m[1], body.slice(open + 1, close));
        j = close;
      }
      const word = language === 'en' && n === 1 ? 'one' : 'other';
      out += render((cases.get(`=${n}`) ?? cases.get(word) ?? cases.get('other') ?? '').replace(/#/g, String(n)), params, language);
    } else if (kind === 'number') {
      out += new Intl.NumberFormat(language).format(Number(params[name]));
    } else {
      out += String(params[name]);
    }
    i = end;
  }
  return out;
}

/**
 * Text of a catalog key in the run language, e.g. `t('events.signUp.heading')` (namespace first, as in the web app).
 * Placeholders without a value stay as `{name}`, so `t(key).split('{startsAt}')[0]` is the fixed prefix.
 */
export function t(key: string, params: Record<string, string | number> = {}, language: Lang = lang): string {
  const [ns, ...path] = key.split('.');
  let node: unknown = catalogs[`${language}/${ns}`];
  for (const part of path) node = (node as Record<string, unknown> | undefined)?.[part];
  if (typeof node !== 'string') throw new Error(`catalog key not found: ${language}/${key}`);
  return render(node, params, language);
}

/** Escapes text for use inside a RegExp. */
export const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const BASE = 'http://localhost:8080';
export const PASSWORD = process.env.SEED_PASSWORD ?? readSeedPassword();

function readSeedPassword(): string {
  // `.env.example` holds the demo password of the seeded users; `.env` is never read.
  const text = readFileSync(join(__dirname, '..', '..', '.env.example'), 'utf8');
  const m = /^SEED_PASSWORD=(.*)$/m.exec(text);
  if (!m) throw new Error('SEED_PASSWORD missing in .env.example');
  return m[1].trim();
}

export const email = (name: string): string => `${name}@seats.test`;

/** Signs in through the login form and waits until the form is gone. */
export async function login(page: Page, name: string, returnTo = '/'): Promise<void> {
  const address = name.includes('@') ? name : email(name);
  await page.goto(`/login?returnTo=${encodeURIComponent(returnTo)}`);
  await page.getByLabel(t('common.auth.email')).fill(address);
  await page.getByLabel(t('common.auth.password')).fill(PASSWORD);
  await page.getByRole('button', { name: t('common.signIn') }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

/** A bearer token through the API (for setup that is not under test). */
export async function apiToken(request: APIRequestContext, name: string): Promise<string> {
  const res = await request.post('/api/auth/login', { data: { email: name.includes('@') ? name : email(name), password: PASSWORD } });
  expect(res.status()).toBe(200);
  return ((await res.json()) as { token: string }).token;
}

export const bearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });

export interface EventRow {
  id: string;
  title: string;
}

/** Finds a public upcoming event by its exact title through the API. */
export async function eventByTitle(request: APIRequestContext, title: string): Promise<EventRow> {
  const res = await request.get('/api/events?limit=100');
  const items = ((await res.json()) as { items: EventRow[] }).items;
  const hit = items.find((e) => e.title === title);
  if (!hit) throw new Error(`event not listed: ${title}`);
  return hit;
}

/** A fresh browser context (own storage) in the run language, signed in as `name`. */
export async function userPage(browser: Browser, name: string, returnTo = '/'): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: BASE, locale: lang === 'vi' ? 'vi-VN' : 'en-US' });
  const page = await context.newPage();
  await login(page, name, returnTo);
  return { context, page };
}

/** The toast (`role="status"`) with this text. */
export const toast = (page: Page, text: string | RegExp) => page.locator('.toasts [role="status"]').filter({ hasText: text });

export interface AdminEventRow {
  id: string;
  title: string;
}

/** Admin API: the event with this exact title (also past ones, which the public list hides). */
export async function adminEvent(request: APIRequestContext, token: string, title: string): Promise<AdminEventRow> {
  const res = await request.get(`/api/admin/events?q=${encodeURIComponent(title)}&pageSize=100`, { headers: bearer(token) });
  expect(res.status()).toBe(200);
  const hit = ((await res.json()) as { items: AdminEventRow[] }).items.find((e) => e.title === title);
  if (!hit) throw new Error(`event not found: ${title}`);
  return hit;
}

/** Admin API: id of the user with this email. */
export async function adminUserId(request: APIRequestContext, token: string, address: string): Promise<string> {
  const res = await request.get(`/api/admin/users?q=${encodeURIComponent(address)}&pageSize=100`, { headers: bearer(token) });
  expect(res.status()).toBe(200);
  const hit = ((await res.json()) as { items: Array<{ id: string; email: string }> }).items.find((u) => u.email === address);
  if (!hit) throw new Error(`user not found: ${address}`);
  return hit.id;
}
