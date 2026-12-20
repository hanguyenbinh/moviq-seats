import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import { AdminAuditEntity } from '../../src/admin/infrastructure/persistence/admin-audit.entity';
import { EventEntity } from '../../src/events/infrastructure/persistence/event.entity';
import { RegistrationEntity } from '../../src/events/infrastructure/persistence/registration.entity';
import { UserEntity } from '../../src/identity/infrastructure/persistence/user.entity';
import { OutboxDeliveryEntity } from '../../src/shared/infrastructure/persistence/outbox-delivery.entity';
import { OutboxEventEntity } from '../../src/shared/infrastructure/persistence/outbox-event.entity';
import { createTestApp, ik, TestApp } from '../support/create-test-app';
import { resetDb, testEm } from '../support/db';
import { addRegistration, insertEvent, insertUser, TestUser } from '../support/factories';
import { flush } from '../support/redis';

const DAY = 24 * 3600 * 1000;
const future = (days = 7) => new Date(Date.now() + days * DAY).toISOString();

interface Call {
  method: 'post' | 'patch' | 'delete';
  path: string;
  body?: object;
  ifMatch?: string;
  as: TestUser;
}

/** One route with `Idempotency-Key`: a call, and `other` — the same key with another path or body (→ 422). */
interface Scenario {
  route: string;
  /** Status of the first, successful answer. */
  status: number;
  /** Bulk routes: one key for the request, per-item replay (R§5). */
  bulk?: boolean;
  make(): Promise<{ call: Call; other: Call }>;
}

/** Mutating routes that carry no Idempotency-Key by design (research.md R§5: register, login, `/me/*` are natural; notifications read is a flag). */
const NOT_IDEMPOTENT = [
  'POST /auth/register',
  'POST /auth/login',
  'PATCH /me/preferences',
  'POST /me/password',
  'POST /me/logout-all',
  'POST /notifications/read',
];

/** Routes of the test probe module (`test/support/probe.module.ts`), not part of the app. */
const TEST_ONLY = ['POST /auth/probe-echo'];

const join = (...parts: string[]) => `/${parts.map((p) => p.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/')}`;
const pathsOf = (v: unknown): string[] => (Array.isArray(v) ? (v as string[]) : [typeof v === 'string' ? v : '']);
const MUTATING = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

/** Every mutating route the Nest router really has (`METHOD /path`), read from the controllers' decorators; test-only routes left out. */
function mutatingRoutes(t: TestApp): string[] {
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
        if (method === undefined || !MUTATING.has(RequestMethod[method])) continue;
        for (const base of bases) {
          for (const sub of pathsOf(Reflect.getMetadata(PATH_METADATA, handler))) {
            const full = join(base, sub);
            const route = `${RequestMethod[method]} ${full}`;
            if (!full.startsWith('/test/') && !TEST_ONLY.includes(route)) found.add(route);
          }
        }
      }
    }
  }
  return [...found].sort();
}

/**
 * T117: every route that takes an `Idempotency-Key` (US8; FR-009 R§5): replay equal and marked; other body → 422; parallel
 * → 409; the answer lost after the commit → the retry gets the stored answer; bulk: items already done answer `ok:true`.
 * The repo has no `@Idempotent()` decorator, so the routes come from the router: every mutating route except the
 * `NOT_IDEMPOTENT` list must have a scenario below (a new route without one fails the first test).
 */
describe('retry matrix (US8)', () => {
  let t: TestApp;
  let admin: TestUser;
  let org: TestUser;
  let member: TestUser;

  beforeAll(async () => {
    t = await createTestApp({ relay: false, scheduler: false });
  });
  afterAll(async () => t?.close());
  beforeEach(async () => {
    t.hooks.reset();
    await resetDb();
    await flush();
    admin = await insertUser({ role: 'ADMIN', name: 'Root' });
    org = await insertUser({ name: 'Organizer' });
    member = await insertUser({ name: 'Member' });
  });

  const send = (c: Call, key: string) => {
    let r = t.http()[c.method](`/api${c.path}`).set('x-test-user', c.as.id).set('Idempotency-Key', key);
    if (c.ifMatch !== undefined) r = r.set('If-Match', c.ifMatch);
    return c.body === undefined ? r : r.send(c.body);
  };

  /** Everything the routes can change, as plain JSON: equal snapshots mean no second effect. */
  async function world(): Promise<unknown> {
    const em = await testEm();
    const users = await em.find(UserEntity, {}, { orderBy: { id: 'asc' } });
    const events = await em.find(EventEntity, {}, { orderBy: { id: 'asc' } });
    const regs = await em.find(RegistrationEntity, {}, { orderBy: { id: 'asc' } });
    const deliveries = await em.find(OutboxDeliveryEntity, {}, { orderBy: { outboxId: 'asc', consumer: 'asc' } });
    return JSON.parse(
      JSON.stringify({
        users: users.map((u) => [u.id, u.status, u.name, u.email, u.role, u.tokenVersion, u.passwordHash]),
        events: events.map((e) => [e.id, e.status, e.version, e.title, e.startsAt, e.capacity, e.confirmedCount, e.waitlistCount]),
        regs: regs.map((r) => [r.id, r.status, r.cancelledBy]),
        audits: await em.count(AdminAuditEntity, {}),
        outbox: await em.count(OutboxEventEntity, {}),
        deliveries: deliveries.map((d) => [d.outboxId, d.consumer, d.attempts, d.deadAt, d.deliveredAt]),
      }),
    );
  }

  const soonEvent = (createdBy: string) => insertEvent({ createdBy, startsAt: new Date(Date.now() + 3 * DAY) });
  const deadDelivery = async (): Promise<string> => {
    const em = await testEm();
    const at = new Date();
    const ev = em.create(OutboxEventEntity, {
      aggregateType: 'event',
      aggregateId: org.id,
      type: 'EventCreated',
      payload: { v: 1, data: {}, meta: { correlationId: 'c', aggregateVersion: 1 } },
      occurredAt: at,
      pendingDeliveries: 0,
      doneAt: at,
    });
    await em.flush();
    em.create(OutboxDeliveryEntity, {
      outboxId: ev.id,
      consumer: 'cache-invalidator',
      availableAt: at,
      attempts: 8,
      lastError: 'boom',
      firstFailedAt: at,
      deliveredAt: null,
      deadAt: at,
    });
    await em.flush();
    return String(ev.id);
  };

  const SCENARIOS: Scenario[] = [
    {
      route: 'POST /events',
      status: 201,
      make: async () => ({
        call: { method: 'post', path: '/events', body: { title: 'Meetup', startsAt: future(), capacity: 5 }, as: member },
        other: { method: 'post', path: '/events', body: { title: 'Other', startsAt: future(), capacity: 5 }, as: member },
      }),
    },
    {
      route: 'POST /events/:id/registrations',
      status: 201,
      make: async () => {
        const [a, b] = [await soonEvent(org.id), await soonEvent(org.id)];
        return {
          call: { method: 'post', path: `/events/${a.id}/registrations`, as: member },
          other: { method: 'post', path: `/events/${b.id}/registrations`, as: member },
        };
      },
    },
    {
      route: 'DELETE /events/:id/registrations/me',
      status: 200,
      make: async () => {
        const [a, b] = [await soonEvent(org.id), await soonEvent(org.id)];
        await addRegistration(a.id, member.id, 'CONFIRMED');
        await addRegistration(b.id, member.id, 'CONFIRMED');
        return {
          call: { method: 'delete', path: `/events/${a.id}/registrations/me`, as: member },
          other: { method: 'delete', path: `/events/${b.id}/registrations/me`, as: member },
        };
      },
    },
    {
      route: 'POST /admin/users',
      status: 201,
      make: async () => {
        const body = { name: 'New', email: 'new@seats.test', role: 'USER', temporaryPassword: 'temp-pass-9' };
        return {
          call: { method: 'post', path: '/admin/users', body, as: admin },
          other: { method: 'post', path: '/admin/users', body: { ...body, email: 'other@seats.test' }, as: admin },
        };
      },
    },
    {
      route: 'POST /admin/users/bulk',
      status: 200,
      bulk: true,
      make: async () => {
        const [u1, u2] = [await insertUser(), await insertUser()];
        return {
          call: { method: 'post', path: '/admin/users/bulk', body: { action: 'disable', ids: [u1.id, u2.id] }, as: admin },
          other: { method: 'post', path: '/admin/users/bulk', body: { action: 'enable', ids: [u1.id, u2.id] }, as: admin },
        };
      },
    },
    {
      route: 'PATCH /admin/users/:id',
      status: 200,
      make: async () => {
        const u = await insertUser({ name: 'Before' });
        return {
          call: { method: 'patch', path: `/admin/users/${u.id}`, body: { name: 'Renamed' }, ifMatch: '"1"', as: admin },
          other: { method: 'patch', path: `/admin/users/${u.id}`, body: { name: 'Other' }, ifMatch: '"1"', as: admin },
        };
      },
    },
    {
      route: 'POST /admin/users/:id/disable',
      status: 200,
      make: async () => {
        const [u1, u2] = [await insertUser(), await insertUser()];
        return {
          call: { method: 'post', path: `/admin/users/${u1.id}/disable`, as: admin },
          other: { method: 'post', path: `/admin/users/${u2.id}/disable`, as: admin },
        };
      },
    },
    {
      route: 'POST /admin/users/:id/enable',
      status: 200,
      make: async () => {
        const [u1, u2] = [await insertUser({ status: 'DISABLED' }), await insertUser({ status: 'DISABLED' })];
        return {
          call: { method: 'post', path: `/admin/users/${u1.id}/enable`, as: admin },
          other: { method: 'post', path: `/admin/users/${u2.id}/enable`, as: admin },
        };
      },
    },
    {
      route: 'POST /admin/users/:id/reset-password',
      status: 204,
      make: async () => {
        const u = await insertUser();
        return {
          call: { method: 'post', path: `/admin/users/${u.id}/reset-password`, body: { temporaryPassword: 'temp-pass-9' }, as: admin },
          other: { method: 'post', path: `/admin/users/${u.id}/reset-password`, body: { temporaryPassword: 'temp-pass-8' }, as: admin },
        };
      },
    },
    {
      route: 'DELETE /admin/users/:id',
      status: 202,
      make: async () => {
        const [u1, u2] = [await insertUser(), await insertUser()];
        return {
          call: { method: 'delete', path: `/admin/users/${u1.id}`, as: admin },
          other: { method: 'delete', path: `/admin/users/${u2.id}`, as: admin },
        };
      },
    },
    {
      route: 'POST /admin/events',
      status: 201,
      make: async () => {
        const body = { title: 'Gala', startsAt: future(), capacity: 5, organizerId: org.id };
        return {
          call: { method: 'post', path: '/admin/events', body, as: admin },
          other: { method: 'post', path: '/admin/events', body: { ...body, title: 'Other' }, as: admin },
        };
      },
    },
    {
      route: 'PATCH /admin/events/:id',
      status: 200,
      make: async () => {
        const e = await soonEvent(org.id);
        return {
          call: { method: 'patch', path: `/admin/events/${e.id}`, body: { title: 'Renamed' }, ifMatch: '"1"', as: admin },
          other: { method: 'patch', path: `/admin/events/${e.id}`, body: { title: 'Other' }, ifMatch: '"1"', as: admin },
        };
      },
    },
    {
      route: 'POST /admin/events/:id/cancel',
      status: 200,
      make: async () => {
        const [a, b] = [await soonEvent(org.id), await soonEvent(org.id)];
        await addRegistration(a.id, member.id, 'CONFIRMED');
        return {
          call: { method: 'post', path: `/admin/events/${a.id}/cancel`, as: admin },
          other: { method: 'post', path: `/admin/events/${b.id}/cancel`, as: admin },
        };
      },
    },
    {
      route: 'POST /admin/events/bulk-cancel',
      status: 200,
      bulk: true,
      make: async () => {
        const [a, b] = [await soonEvent(org.id), await soonEvent(org.id)];
        return {
          call: { method: 'post', path: '/admin/events/bulk-cancel', body: { ids: [a.id, b.id] }, as: admin },
          other: { method: 'post', path: '/admin/events/bulk-cancel', body: { ids: [a.id] }, as: admin },
        };
      },
    },
    {
      route: 'POST /admin/events/:id/registrations',
      status: 201,
      make: async () => {
        const e = await soonEvent(org.id);
        const other = await insertUser();
        return {
          call: { method: 'post', path: `/admin/events/${e.id}/registrations`, body: { userId: member.id }, as: admin },
          other: { method: 'post', path: `/admin/events/${e.id}/registrations`, body: { userId: other.id }, as: admin },
        };
      },
    },
    {
      route: 'DELETE /admin/events/:id/registrations/:registrationId',
      status: 200,
      make: async () => {
        const e = await soonEvent(org.id);
        const r1 = await addRegistration(e.id, member.id, 'CONFIRMED');
        const r2 = await addRegistration(e.id, (await insertUser()).id, 'CONFIRMED');
        return {
          call: { method: 'delete', path: `/admin/events/${e.id}/registrations/${r1.id}`, as: admin },
          other: { method: 'delete', path: `/admin/events/${e.id}/registrations/${r2.id}`, as: admin },
        };
      },
    },
    {
      route: 'POST /admin/events/:id/registrations/bulk-remove',
      status: 200,
      bulk: true,
      make: async () => {
        const e = await soonEvent(org.id);
        const r1 = await addRegistration(e.id, member.id, 'CONFIRMED');
        const r2 = await addRegistration(e.id, (await insertUser()).id, 'CONFIRMED');
        return {
          call: { method: 'post', path: `/admin/events/${e.id}/registrations/bulk-remove`, body: { registrationIds: [r1.id, r2.id] }, as: admin },
          other: { method: 'post', path: `/admin/events/${e.id}/registrations/bulk-remove`, body: { registrationIds: [r1.id] }, as: admin },
        };
      },
    },
    {
      route: 'POST /admin/outbox/:outboxId/:consumer/retry',
      status: 200,
      make: async () => {
        const [a, b] = [await deadDelivery(), await deadDelivery()];
        return {
          call: { method: 'post', path: `/admin/outbox/${a}/cache-invalidator/retry`, as: admin },
          other: { method: 'post', path: `/admin/outbox/${b}/cache-invalidator/retry`, as: admin },
        };
      },
    },
  ];

  it('the router has a scenario for every mutating route except the ones without a key (cannot pass on an empty router)', () => {
    expect(SCENARIOS).toHaveLength(18);
    const idempotent = mutatingRoutes(t).filter((r) => !NOT_IDEMPOTENT.includes(r));
    expect(idempotent).toEqual(SCENARIOS.map((s) => s.route).sort());
    expect(mutatingRoutes(t)).toEqual(expect.arrayContaining(NOT_IDEMPOTENT));
  });

  describe.each(SCENARIOS.map((s) => [s.route, s] as const))('%s', (_route, s) => {
    it('replay: sent 3 times → one effect, three equal answers, replays marked Idempotent-Replayed', async () => {
      const { call } = await s.make();
      const key = ik();
      const before = await world();
      const first = await send(call, key);
      expect(first.status).toBe(s.status);
      expect(first.headers['idempotent-replayed']).toBeUndefined();
      const afterFirst = await world();
      expect(afterFirst).not.toEqual(before);
      for (let i = 0; i < 2; i++) {
        const again = await send(call, key);
        expect([again.status, again.body, again.headers['idempotent-replayed']]).toEqual([first.status, first.body, 'true']);
      }
      expect(await world()).toEqual(afterFirst);
    });

    it('mismatch: the same key with another path or body → 422 IDEMPOTENCY_KEY_MISMATCH, nothing changes', async () => {
      const { call, other } = await s.make();
      const key = ik();
      expect((await send(call, key)).status).toBe(s.status);
      const afterFirst = await world();
      const res = await send(other, key);
      expect([res.status, res.body.code]).toEqual([422, 'IDEMPOTENCY_KEY_MISMATCH']);
      expect(await world()).toEqual(afterFirst);
    });

    it('parallel: the same key while the first call is in progress → 409 IDEMPOTENCY_IN_PROGRESS + Retry-After: 1; the first still commits once', async () => {
      const { call } = await s.make();
      const key = ik();
      const before = await world();
      const pause = t.hooks.pause('beforeCommit');
      const first = send(call, key).then((r) => r);
      await pause.reached;
      const second = await send(call, key);
      expect([second.status, second.body.code, second.headers['retry-after']]).toEqual([409, 'IDEMPOTENCY_IN_PROGRESS', '1']);
      pause.release();
      const done = await first;
      expect(done.status).toBe(s.status);
      const afterFirst = await world();
      expect(afterFirst).not.toEqual(before);
      const replay = await send(call, key);
      expect([replay.status, replay.body, replay.headers['idempotent-replayed']]).toEqual([done.status, done.body, 'true']);
      expect(await world()).toEqual(afterFirst);
    });

    if (!s.bulk) {
      it('abort: the answer is lost after the commit (the client sees an error) → the retry returns the stored answer, one effect', async () => {
        const { call } = await s.make();
        const key = ik();
        const before = await world();
        t.hooks.failOnce('afterCommitBeforeResponse', new Error('client went away'));
        const lost = await send(call, key);
        expect(lost.status).toBeGreaterThanOrEqual(500);
        const afterCommit = await world();
        expect(afterCommit).not.toEqual(before);
        const retry = await send(call, key);
        expect([retry.status, retry.headers['idempotent-replayed']]).toEqual([s.status, 'true']);
        expect(await world()).toEqual(afterCommit);
        const again = await send(call, key);
        expect([again.status, again.body]).toEqual([retry.status, retry.body]);
      });
    } else {
      it('abort: the answer is lost after the first item commits → the retry replays that item (ok:true, not run twice) and finishes the rest', async () => {
        const { call } = await s.make();
        const key = ik();
        const before = await world();
        t.hooks.failOnce('afterCommit', Object.assign(new Error('Connection terminated'), { code: '57P01' }));
        const lost = await send(call, key);
        expect(lost.status).toBeGreaterThanOrEqual(500);
        const afterLost = await world();
        expect(afterLost).not.toEqual(before);
        const retry = await send(call, key);
        expect(retry.status).toBe(200);
        expect(retry.body.results).toHaveLength(2);
        expect(retry.body.results.map((r: { ok: boolean }) => r.ok)).toEqual([true, true]);
        const afterRetry = await world();
        expect(afterRetry).not.toEqual(afterLost);
        const again = await send(call, key);
        expect([again.status, again.body, again.headers['idempotent-replayed']]).toEqual([200, retry.body, 'true']);
        expect(await world()).toEqual(afterRetry);
      });
    }
  });

  describe('bulk items already done', () => {
    it('a new key over items already in the wanted state → ok:true for each (the single route is a no-op too)', async () => {
      const [u1, u2] = [await insertUser({ status: 'DISABLED' }), await insertUser({ status: 'DISABLED' })];
      const res = await send({ method: 'post', path: '/admin/users/bulk', body: { action: 'disable', ids: [u1.id, u2.id] }, as: admin }, ik());
      expect(res.status).toBe(200);
      expect(res.body.results.map((r: { ok: boolean }) => r.ok)).toEqual([true, true]);
    });

    it('a mixed answer (one item refused, one done) replays equal under the same key', async () => {
      const e = await soonEvent(org.id);
      const done = await addRegistration(e.id, member.id, 'CANCELLED');
      const live = await addRegistration(e.id, (await insertUser()).id, 'CONFIRMED');
      const call: Call = {
        method: 'post',
        path: `/admin/events/${e.id}/registrations/bulk-remove`,
        body: { registrationIds: [done.id, live.id] },
        as: admin,
      };
      const key = ik();
      const first = await send(call, key);
      const byId = (b: { results: Array<{ id: string; ok: boolean; code?: string }> }) => Object.fromEntries(b.results.map((r) => [r.id, r]));
      expect(byId(first.body)[done.id]).toMatchObject({ ok: false, code: 'NOT_SIGNED_UP' });
      expect(byId(first.body)[live.id]).toMatchObject({ ok: true });
      const again = await send(call, key);
      expect([again.body, again.headers['idempotent-replayed']]).toEqual([first.body, 'true']);
    });
  });
});
