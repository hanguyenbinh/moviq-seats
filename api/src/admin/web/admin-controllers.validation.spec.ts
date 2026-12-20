import { DomainError } from '../../shared/domain/domain-error';
import { AdminEventsController } from './events.controller';
import { AdminRegistrationsController } from './registrations.controller';
import { UsersController } from './users.controller';

type Ctor<T> = new (...a: unknown[]) => T;
const fieldsOf = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (e) {
    return (e as DomainError).fields;
  }
  throw new Error('expected a throw');
};
const REPEATED = ['name:asc', 'email:asc'];
const SORT = [{ field: 'sort', rule: 'string', params: {} }];

/** Review finding A6: a repeated `?sort=` on an export answers 400 like the list routes (R§12). */
describe('admin export routes: repeated sort', () => {
  const never = { acquire: () => { throw new Error('slot must not be taken'); } };
  const req = { user: { id: 'a1' }, requestId: 'r' } as never;

  it('GET /admin/events/export.csv → 400 VALIDATION_FAILED sort', async () => {
    const c = new (AdminEventsController as unknown as Ctor<AdminEventsController>)(...Array(13).fill(undefined));
    Object.assign(c, { exportSlot: never, clock: { now: () => new Date() } });
    expect(await fieldsOf(() => c.exportCsv({ sort: ['title:asc', 'title:desc'] }, req, {} as never))).toEqual(SORT);
  });

  it('GET /admin/users/export.csv → 400 VALIDATION_FAILED sort', async () => {
    const c = new (UsersController as unknown as Ctor<UsersController>)(...Array(13).fill(undefined));
    Object.assign(c, { exportSlot: never });
    expect(await fieldsOf(() => c.exportCsv({ sort: REPEATED }, req, {} as never))).toEqual(SORT);
  });
});

/** Review finding A7: the Idempotency-Key is validated before the event is read (R§3 order; as the sibling bulk routes). */
describe('POST /admin/events/:id/registrations/bulk-remove', () => {
  it('missing key + unknown event → the key error, not 404', async () => {
    const c = new (AdminRegistrationsController as unknown as Ctor<AdminRegistrationsController>)(...Array(12).fill(undefined));
    Object.assign(c, { uow: { read: () => ({}) }, reads: { find: async () => null } });
    const req = { user: { id: 'a1', tokenVersion: 1 }, requestId: 'r' } as never;
    await expect(c.bulk('0190a6f0-0000-7000-8000-000000000000', { registrationIds: [] }, undefined, req, {} as never)).rejects.toMatchObject({
      code: 'IDEMPOTENCY_KEY_REQUIRED',
    });
  });
});
