import { FakeIds, FakeUnitOfWork, FixedClock } from '../../../test/support/fakes';
import { MemoryIdempotencyStore } from '../../../test/support/fakes/memory-idempotency-store';
import { CommandRunner } from '../../shared/application/command-runner';
import { NO_HOOKS } from '../../shared/application/hooks';
import { ReadScope, Tx } from '../../shared/application/unit-of-work';
import { AdminGetEventQuery } from '../application/queries/get-event.query';
import { AdminEventsController } from './events.controller';
import { AdminRegistrationsController } from './registrations.controller';

const EVENT = '0190a6f0-0000-7000-8000-0000000000e1';
const ADMIN = '0190a6f0-0000-7000-8000-0000000000ad';

class BusyReadPoolUow extends FakeUnitOfWork {
  reads = 0;
  busy = true;
  override read(): ReadScope {
    this.reads += 1;
    if (this.busy) throw new Error('read pool busy (acquire timeout)');
    return { kind: 'read' };
  }
}

/** A rejection becomes a value, so a failing case reports an assertion diff instead of a bare throw. */
const settle = (p: Promise<unknown>): Promise<unknown> => p.then((v) => v, (e: Error) => ({ rejected: e.message }));

/** R§5 "after commit nothing changes the answer", admin routes that read after commit (review D1, same class). */
describe('admin controllers: the first response is built inside the effect tx (review D1)', () => {
  let uow: BusyReadPoolUow;
  let runner: CommandRunner;
  const clock = new FixedClock();
  let db: { name: string; version: number; status: 'CONFIRMED' | 'WAITLISTED'; seq: number; ahead: number };
  const res = () => ({ setHeader: jest.fn(), status: jest.fn() }) as never;
  const req = { user: { id: ADMIN, role: 'ADMIN', tokenVersion: 1 }, requestId: 'r-1' } as never;
  const concurrentChange = (tx: Tx) =>
    tx.afterCommit(() => {
      db = { name: 'Renamed', version: 99, status: 'CONFIRMED', seq: 1, ahead: 0 };
    });

  const adminReads = {
    find: jest.fn(async (scope: ReadScope) => {
      if (scope.kind === 'read' && uow.busy) throw new Error('read pool busy (acquire timeout)');
      return {
        id: EVENT,
        title: 'Concert',
        startsAt: new Date('2027-01-01T00:00:00.000Z'),
        capacity: 4,
        confirmedCount: 3,
        waitlistCount: 0,
        status: 'SCHEDULED',
        organizerId: 'o1',
        organizerName: 'Org',
        createdAt: new Date('2026-12-01T00:00:00.000Z'),
        version: db.version,
        detailsVersion: 3,
      };
    }),
    userNames: jest.fn(async (scope: ReadScope) => {
      if (scope.kind === 'read' && uow.busy) throw new Error('read pool busy (acquire timeout)');
      return new Map([['u1', { name: db.name, status: 'ACTIVE' }]]);
    }),
    waitlistPosition: jest.fn(async () => db.ahead + 1),
  };
  const registrations = {
    findById: jest.fn(async (scope: ReadScope) => {
      if (scope.kind === 'read' && uow.busy) throw new Error('read pool busy (acquire timeout)');
      return { snapshot: () => ({ id: 'reg-1', userId: 'u1', status: db.status, seq: db.seq }) };
    }),
  };

  const events = () =>
    new (AdminEventsController as unknown as new (...a: unknown[]) => AdminEventsController)(
      runner,
      clock,
      uow,
      undefined,
      undefined,
      {
        prepare: (b: unknown) => b,
        execute: async (tx: Tx) => {
          concurrentChange(tx);
          return { id: EVENT, promotedUserIds: ['u1'] };
        },
      },
      undefined, undefined, undefined,
      new AdminGetEventQuery(uow, adminReads as never, clock),
    );

  const regs = () =>
    new (AdminRegistrationsController as unknown as new (...a: unknown[]) => AdminRegistrationsController)(
      runner,
      uow,
      undefined,
      {
        execute: async (tx: Tx) => {
          concurrentChange(tx);
          return { registrationId: 'reg-1', status: 'WAITLISTED', version: 7 };
        },
      },
      undefined, undefined, undefined,
      adminReads,
      registrations,
    );

  beforeEach(() => {
    uow = new BusyReadPoolUow();
    runner = new CommandRunner(
      uow,
      new MemoryIdempotencyStore(),
      { acquire: async () => () => undefined },
      NO_HOOKS,
      clock,
      new FakeIds(),
      { hmacSecret: 's', leaseMs: 60_000, heartbeatMs: 10_000 },
    );
    db = { name: 'Lan Nguyen', version: 8, status: 'WAITLISTED', seq: 5, ahead: 2 };
    jest.clearAllMocks();
  });

  it('happy: PATCH /admin/events/:id with the read pool busy answers the event and the promoted names read inside the tx', async () => {
    const body = await settle(events().update(EVENT, { title: 'x' } as never, '"3"', 'key-1', req, res()));
    expect(body).toMatchObject({ event: { id: EVENT, version: 8, detailsVersion: 3 }, promotedUserIds: ['u1'], promotedNames: ['Lan Nguyen'] });
    expect(uow.reads).toBe(0);
  });

  it('edge: a rename committed right after our COMMIT does not change the PATCH answer; the replay reads again', async () => {
    await settle(events().update(EVENT, { title: 'x' } as never, '"3"', 'key-2', req, res()));
    uow.busy = false;
    const r = res();
    const again = await settle(events().update(EVENT, { title: 'x' } as never, '"3"', 'key-2', req, r));
    expect(again).toMatchObject({ promotedNames: ['Renamed'], event: { version: 99 } });
    expect((r as { setHeader: jest.Mock }).setHeader).toHaveBeenCalledWith('Idempotent-Replayed', 'true');
  });

  it('happy: POST /admin/events/:id/registrations with the read pool busy answers status and position read inside the tx', async () => {
    const r = res();
    const body = await settle(regs().add(EVENT, { userId: 'u1' } as never, 'key-3', req, r));
    expect(body).toEqual({ id: 'reg-1', status: 'WAITLISTED', position: 3, version: 7 });
    expect((r as { status: jest.Mock }).status).toHaveBeenCalledWith(201);
    expect(uow.reads).toBe(0);
  });

  it('edge: a promotion committed right after our COMMIT does not change the add answer; the replay reads again', async () => {
    await settle(regs().add(EVENT, { userId: 'u1' } as never, 'key-4', req, res()));
    uow.busy = false;
    expect(await settle(regs().add(EVENT, { userId: 'u1' } as never, 'key-4', req, res()))).toEqual({ id: 'reg-1', status: 'CONFIRMED', version: 7 });
  });
});
