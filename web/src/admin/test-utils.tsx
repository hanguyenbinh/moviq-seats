import { screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { TOKEN_KEY } from '../auth/AuthProvider';
import { setLanguage } from '../i18n';
import { fakeApi, type FakeRoute } from '../test/fake-api';
import { renderPage } from '../test/render-auth';

export const ME = { id: 'a1', name: 'Root', email: 'root@example.com', role: 'ADMIN', preferredLocale: 'en', mustChangePassword: false };

/** Signed-in admin + `GET /api/me`, the page at `path` (route pattern `route`); `extra` routes keyed `"METHOD path?query"`. */
export function renderAdmin(ui: ReactElement, o: { path: string; route: string; routes?: Record<string, FakeRoute> }) {
  localStorage.clear();
  setLanguage('en');
  localStorage.setItem(TOKEN_KEY, 'tok');
  const api = fakeApi({ 'GET /api/me': { status: 200, body: ME }, ...o.routes });
  renderPage(ui, { path: o.path, route: o.route, fetchFn: api.fetchFn });
  return api;
}

export const ok = (body: unknown): FakeRoute => ({ status: 200, body });
export const fail = (status: number, code: string, extra: Record<string, unknown> = {}): FakeRoute => ({
  status,
  body: { code, params: {}, ...extra },
});
export const pageOf = (items: unknown[], o: { page?: number; pageSize?: number; total?: number } = {}) => ({
  items,
  page: o.page ?? 1,
  pageSize: o.pageSize ?? 20,
  total: o.total ?? items.length,
});
/** Request keys (`METHOD path?query`) made so far. */
export const keys = (api: ReturnType<typeof fakeApi>) => api.calls().map((c) => c.key);
/** Indexes and calls of requests whose key starts with `prefix`. */
export const callsTo = (api: ReturnType<typeof fakeApi>, prefix: string) =>
  api.calls().flatMap((c, i) => (c.key.startsWith(prefix) ? [{ ...c, i }] : []));
export const where = (): string | null => screen.getByTestId('where').textContent;
/** Query string as the pages build it: `URLSearchParams` in the given order. */
export const qs = (o: Record<string, string>): string => new URLSearchParams(o).toString();
