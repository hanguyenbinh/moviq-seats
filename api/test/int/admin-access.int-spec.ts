import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import { createTestApp, TestApp } from '../support/create-test-app';
import { resetDb } from '../support/db';
import { insertUser } from '../support/factories';
import { flush } from '../support/redis';

/** The 29 admin routes of contracts/api.md §Admin (`disable` and `enable` counted apart). */
const CONTRACT_ROUTES = [
  'GET /admin/dashboard',
  'GET /admin/users',
  'POST /admin/users',
  'GET /admin/users/:id',
  'PATCH /admin/users/:id',
  'POST /admin/users/:id/disable',
  'POST /admin/users/:id/enable',
  'POST /admin/users/:id/reset-password',
  'DELETE /admin/users/:id',
  'GET /admin/users/:id/registrations',
  'POST /admin/users/bulk',
  'GET /admin/users/export.csv',
  'GET /admin/events',
  'POST /admin/events',
  'GET /admin/events/:id',
  'PATCH /admin/events/:id',
  'POST /admin/events/:id/cancel',
  'POST /admin/events/bulk-cancel',
  'GET /admin/events/export.csv',
  'GET /admin/events/:id/registrations',
  'POST /admin/events/:id/registrations',
  'DELETE /admin/events/:id/registrations/:registrationId',
  'POST /admin/events/:id/registrations/bulk-remove',
  'GET /admin/events/:id/registrations/export.csv',
  'GET /admin/events/:id/promotions',
  'GET /admin/outbox',
  'POST /admin/outbox/:outboxId/:consumer/retry',
  'GET /admin/health',
  'GET /admin/audit',
].sort();

const join = (...parts: string[]) => `/${parts.map((p) => p.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/')}`;
const pathsOf = (v: unknown): string[] => (Array.isArray(v) ? (v as string[]) : [typeof v === 'string' ? v : '']);

/** Every `/admin/*` route the Nest router really has: `METHOD /admin/...` read from the controllers' decorators. */
function adminRoutes(t: TestApp): string[] {
  const found = new Set<string>();
  for (const module of t.app.get(ModulesContainer).values()) {
    for (const wrapper of module.controllers.values()) {
      const ctrl = wrapper.metatype as (new (...a: never[]) => object) | null;
      if (!ctrl) continue;
      const bases = pathsOf(Reflect.getMetadata(PATH_METADATA, ctrl));
      for (const name of Object.getOwnPropertyNames(ctrl.prototype)) {
        const handler = (ctrl.prototype as Record<string, unknown>)[name];
        if (typeof handler !== 'function') continue;
        const method = Reflect.getMetadata(METHOD_METADATA, handler) as number | undefined;
        if (method === undefined) continue;
        for (const base of bases) {
          for (const sub of pathsOf(Reflect.getMetadata(PATH_METADATA, handler))) {
            const full = join(base, sub);
            if (full.startsWith('/admin/') || full === '/admin') found.add(`${RequestMethod[method]} ${full}`);
          }
        }
      }
    }
  }
  return [...found].sort();
}

/** T090: every admin route is closed to anonymous callers (401) and to USER (403) (R§3 step 6; contracts/api.md §Admin). */
describe('admin access (US11)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({ relay: false, scheduler: false });
  });
  afterAll(async () => t?.close());
  beforeEach(async () => {
    await resetDb();
    await flush();
  });

  it('the router has exactly the 29 admin routes of the contract (cannot pass on an empty router)', () => {
    expect(CONTRACT_ROUTES).toHaveLength(29);
    expect(adminRoutes(t)).toEqual(CONTRACT_ROUTES);
  });

  it('negative: anonymous → 401, USER → 403, never 2xx — on every admin route', async () => {
    const user = await insertUser({ role: 'USER' });
    const id = '0198a000-0000-7000-8000-000000000001';
    const routes = adminRoutes(t);
    expect(routes.length).toBeGreaterThan(0);
    const outcomes: Array<[string, number, number]> = [];
    for (const route of routes) {
      const [method, template] = route.split(' ');
      const path = `/api${template.replace(':consumer', 'cache-invalidator').replace(/:\w+/g, id)}`;
      const call = (as?: string) => {
        const req = t.http()[method.toLowerCase() as 'get' | 'post' | 'patch' | 'delete'](path);
        return as ? req.set('x-test-user', as) : req;
      };
      outcomes.push([route, (await call()).status, (await call(user.id)).status]);
    }
    expect(outcomes.filter(([, anon, usr]) => anon !== 401 || usr !== 403)).toEqual([]);
  });
});
