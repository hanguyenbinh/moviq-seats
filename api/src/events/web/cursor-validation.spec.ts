import { DomainError } from '../../shared/domain/domain-error';
import { encodeCursor } from '../../shared/web/list-params';
import { NotificationsController } from '../../notifications/web/notifications.controller';
import { EventsController } from './events.controller';

const U = '0190a6f0-0000-7000-8000-000000000000';
const AT = '2026-12-01T10:00:00.000Z';
const BAD_ID = '-'.repeat(36);

const fieldsOf = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (e) {
    return (e as DomainError).fields;
  }
  throw new Error('expected a throw');
};
const CURSOR = [{ field: 'cursor', rule: 'cursor', params: {} }];

/** Review finding A2: every cursor decoder rejects a malformed key with 400 `cursor`, not a database error (R§12). */
describe('cursor decoders', () => {
  const page = { items: [], next: null };
  const events = new (EventsController as unknown as new (...a: unknown[]) => EventsController)(
    undefined, undefined, undefined, undefined, undefined, undefined,
    { execute: jest.fn(async () => page) },
    { execute: jest.fn(async () => page) },
    { execute: jest.fn(async () => page) },
  );
  const manage = new (EventsController as unknown as new (...a: unknown[]) => EventsController)(
    ...Array(13).fill(undefined),
    { execute: jest.fn(async () => page) },
  );
  const notes = new (NotificationsController as unknown as new (...a: unknown[]) => NotificationsController)({
    execute: jest.fn(async () => ({ items: [], unread: 0, next: null, etag: '"e"' })),
  });
  const res = { setHeader: jest.fn(), status: jest.fn() } as never;
  const req = { user: { id: U, role: 'USER' } } as never;

  const badKeys = [
    { at: AT, id: BAD_ID, startsAt: AT },
    { at: '0000-01-01T00:00:00.000Z', id: U, startsAt: '0000-01-01T00:00:00.000Z' },
    { at: '-271821-04-20T00:00:00.000Z', id: U, startsAt: '-271821-04-20T00:00:00.000Z' },
  ];

  it.each(badKeys)('negative: GET /events with %p → 400 cursor', async (k) => {
    expect(await fieldsOf(() => events.list(encodeCursor({ startsAt: k.startsAt, id: k.id })))).toEqual(CURSOR);
  });
  it.each(badKeys)('negative: GET /events/:id/attendees with %p → 400 cursor', async (k) => {
    expect(await fieldsOf(() => events.attendees(U, encodeCursor({ at: k.at, id: k.id })))).toEqual(CURSOR);
  });
  it.each(badKeys)('negative: GET /events/:id/manage attendees with %p → 400 cursor', async (k) => {
    expect(await fieldsOf(() => manage.manage(U, req, 'attendees', encodeCursor({ at: k.at, id: k.id })))).toEqual(CURSOR);
  });
  it('negative: GET /events/:id/manage promotions with a 36-dash id → 400 cursor', async () => {
    expect(await fieldsOf(() => manage.manage(U, req, 'promotions', encodeCursor({ id: BAD_ID })))).toEqual(CURSOR);
  });
  it.each(badKeys)('negative: GET /notifications with %p → 400 cursor', async (k) => {
    expect(await fieldsOf(() => notes.items(req, undefined, res, encodeCursor({ at: k.at, id: k.id })))).toEqual(CURSOR);
  });

  it('happy: a valid cursor still works on every decoder', async () => {
    await expect(events.list(encodeCursor({ startsAt: AT, id: U }))).resolves.toBeDefined();
    await expect(events.attendees(U, encodeCursor({ at: AT, id: U }))).resolves.toBeDefined();
    await expect(manage.manage(U, req, 'attendees', encodeCursor({ at: AT, id: U }))).resolves.toBeDefined();
    await expect(manage.manage(U, req, 'promotions', encodeCursor({ id: U }))).resolves.toBeDefined();
    await expect(notes.items(req, undefined, res, encodeCursor({ at: AT, id: U }))).resolves.toBeDefined();
  });
});
