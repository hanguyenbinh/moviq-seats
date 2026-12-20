import { FakeIds, FakeUnitOfWork, FixedClock } from '../../../test/support/fakes';
import { MemoryIdempotencyStore } from '../../../test/support/fakes/memory-idempotency-store';
import { CommandRunner } from '../../shared/application/command-runner';
import { NO_HOOKS } from '../../shared/application/hooks';
import { ReadScope, Tx } from '../../shared/application/unit-of-work';
import { EventsController } from './events.controller';

const EVENT = '0190a6f0-0000-7000-8000-0000000000e1';
const USER = '0190a6f0-0000-7000-8000-0000000000a1';

/** The read pool is busy: any read through `uow.read()` / `readSnapshot` fails (R§5: nothing after commit may change the answer). */
class BusyReadPoolUow extends FakeUnitOfWork {
  reads = 0;
  busy = true;
  override read(): ReadScope {
    this.reads += 1;
    if (this.busy) throw new Error('read pool busy (acquire timeout)');
    return { kind: 'read' };
  }
}

/** A rejection becomes a value, so a failing case reports an assertion diff (the error text) instead of a bare throw. */
const settle = (p: Promise<unknown>): Promise<unknown> => p.then((v) => v, (e: Error) => ({ rejected: e.message }));

/** R§5 "after commit nothing changes the answer": the first response is built from rows read inside the effect tx. */
describe('events controller: the first response is built inside the effect tx (review D1)', () => {
  let uow: BusyReadPoolUow;
  let store: MemoryIdempotencyStore;
  let runner: CommandRunner;
  /** What the "database" holds; `afterCommit` hooks of the fake use cases change it, like a concurrent writer. */
  let db: { status: 'CONFIRMED' | 'WAITLISTED'; seq: number; ahead: number; version: number; promotedName: string | null };
  const scopes: string[] = [];
  const res = () => ({ setHeader: jest.fn(), status: jest.fn() }) as never;
  const req = { user: { id: USER, role: 'USER', tokenVersion: 1 }, requestId: 'r-1' } as never;

  const registrations = {
    findById: jest.fn(async (scope: ReadScope) => {
      scopes.push(`reg:${scope.kind}`);
      return { snapshot: () => ({ id: 'reg-1', userId: 'u-promoted', status: db.status, seq: db.seq }) };
    }),
  };
  const reads = {
    waitlistedBefore: jest.fn(async (scope: ReadScope) => {
      scopes.push(`before:${scope.kind}`);
      return db.ahead;
    }),
    head: jest.fn(async (scope: ReadScope) => {
      scopes.push(`head:${scope.kind}`);
      return { version: db.version, startsAt: '2027-01-01T00:00:00.000Z' };
    }),
    userName: jest.fn(async (scope: ReadScope) => {
      scopes.push(`name:${scope.kind}`);
      return db.promotedName;
    }),
  };
  const events = {
    findById: jest.fn(async (scope: ReadScope) => {
      scopes.push(`event:${scope.kind}`);
      return { snapshot: () => ({ id: EVENT, title: 'Concert', startsAt: new Date('2027-01-01T00:00:00.000Z'), capacity: 2, status: 'SCHEDULED', version: db.version }) };
    }),
  };

  /** What a committed write changes for a later reader (another request, after our COMMIT). */
  const concurrentChange = (tx: Tx) =>
    tx.afterCommit(() => {
      db = { status: 'CONFIRMED', seq: 1, ahead: 0, version: 99, promotedName: 'Someone Else' };
    });

  const controller = (over: { signUp?: unknown; cancel?: unknown; create?: unknown } = {}) =>
    new (EventsController as unknown as new (...a: unknown[]) => EventsController)(
      over.create ?? {
        prepare: (b: unknown) => b,
        execute: async (tx: Tx) => {
          concurrentChange(tx);
          return { snapshot: () => ({ id: EVENT, title: 'Concert', startsAt: new Date('2027-01-01T00:00:00.000Z'), capacity: 2, status: 'SCHEDULED', version: 1 }) };
        },
      },
      runner,
      uow,
      events,
      undefined, undefined, undefined, undefined, undefined,
      over.signUp ?? {
        execute: async (tx: Tx) => {
          concurrentChange(tx);
          return { alreadySignedUp: false, registrationId: 'reg-1', status: 'WAITLISTED', version: 7 };
        },
      },
      registrations,
      reads,
      over.cancel ?? {
        execute: async (tx: Tx) => {
          concurrentChange(tx);
          return { promotedRegistrationId: 'reg-1', version: 4 };
        },
      },
    );

  beforeEach(() => {
    uow = new BusyReadPoolUow();
    store = new MemoryIdempotencyStore();
    runner = new CommandRunner(
      uow,
      store,
      { acquire: async () => () => undefined },
      NO_HOOKS,
      new FixedClock(),
      new FakeIds(),
      { hmacSecret: 's', leaseMs: 60_000, heartbeatMs: 10_000 },
    );
    db = { status: 'WAITLISTED', seq: 5, ahead: 2, version: 7, promotedName: 'Lan Nguyen' };
    scopes.length = 0;
    jest.clearAllMocks();
  });

  it('happy: sign-up with the read pool busy after commit still answers 201 with the committed status, position and version', async () => {
    const r = res();
    const body = await settle(controller().signUp(EVENT, 'key-1', req, r));
    expect(body).toEqual({ status: 'WAITLISTED', position: 3, version: 7 });
    expect((r as { status: jest.Mock }).status).toHaveBeenCalledWith(201);
    expect(uow.reads).toBe(0);
    expect(scopes.every((s) => s.endsWith(':write'))).toBe(true);
  });

  it('edge: a change committed right after our COMMIT does not change the sign-up answer', async () => {
    const body = await settle(controller().signUp(EVENT, 'key-2', req, res()));
    expect(body).toEqual({ status: 'WAITLISTED', position: 3, version: 7 });
    expect(db.status).toBe('CONFIRMED'); // the concurrent change did happen
  });

  it('edge: alreadySignedUp answers 200 with the flag, from rows read inside the tx', async () => {
    const r = res();
    const body = await settle(controller({ signUp: { execute: async () => ({ alreadySignedUp: true, registrationId: 'reg-1', status: 'WAITLISTED', version: 7 }) } }).signUp(EVENT, 'key-3', req, r));
    expect(body).toEqual({ status: 'WAITLISTED', position: 3, version: 7, alreadySignedUp: true });
    expect((r as { status: jest.Mock }).status).toHaveBeenCalledWith(200);
  });

  it('happy: a CONFIRMED sign-up has no position and reads no waitlist', async () => {
    db.status = 'CONFIRMED';
    const body = await settle(controller().signUp(EVENT, 'key-4', req, res()));
    expect(body).toEqual({ status: 'CONFIRMED', version: 7 });
    expect(reads.waitlistedBefore).not.toHaveBeenCalled();
  });

  it('happy: cancel with the read pool busy answers with the promoted name read inside the tx', async () => {
    const body = await settle(controller().cancel(EVENT, 'key-5', req, res()));
    expect(body).toEqual({ cancelled: true, promotedName: 'Lan Nguyen', version: 4 });
    expect(uow.reads).toBe(0);
  });

  it('edge: a rename committed right after our COMMIT does not change the cancel answer; nobody promoted reads nothing', async () => {
    expect(await settle(controller().cancel(EVENT, 'key-6', req, res()))).toEqual({ cancelled: true, promotedName: 'Lan Nguyen', version: 4 });
    const none = await settle(controller({ cancel: { execute: async () => ({ promotedRegistrationId: null, version: 5 }) } }).cancel(EVENT, 'key-7', req, res()));
    expect(none).toEqual({ cancelled: true, promotedName: null, version: 5 });
  });

  it('happy: create event with the read pool busy answers 201 from the event written in the tx', async () => {
    const r = res();
    const body = await settle(controller().create({ title: 'Concert' } as never, 'key-8', req, r));
    expect(body).toEqual({ id: EVENT, title: 'Concert', startsAt: '2027-01-01T00:00:00.000Z', capacity: 2, status: 'SCHEDULED', version: 1 });
    expect((r as { status: jest.Mock }).status).toHaveBeenCalledWith(201);
    expect(events.findById).not.toHaveBeenCalled();
    expect(uow.reads).toBe(0);
  });

  it('edge: the replay of a sign-up key resolves again from the read pool (R§5), flagged Idempotent-Replayed', async () => {
    await settle(controller().signUp(EVENT, 'key-9', req, res()));
    uow.busy = false;
    db = { status: 'CONFIRMED', seq: 1, ahead: 0, version: 99, promotedName: null };
    const r = res();
    const body = await settle(controller().signUp(EVENT, 'key-9', req, r));
    expect(body).toEqual({ status: 'CONFIRMED', version: 99 });
    expect((r as { setHeader: jest.Mock }).setHeader).toHaveBeenCalledWith('Idempotent-Replayed', 'true');
    expect(uow.reads).toBe(1);
  });

  it('edge: the replay of a cancel key and a create key resolve again from the read pool', async () => {
    await settle(controller().cancel(EVENT, 'key-10', req, res()));
    await settle(controller().create({ title: 'Concert' } as never, 'key-11', req, res()));
    uow.busy = false;
    db.promotedName = 'Renamed';
    db.version = 12;
    expect(await settle(controller().cancel(EVENT, 'key-10', req, res()))).toEqual({ cancelled: true, promotedName: 'Renamed', version: 4 });
    expect(await settle(controller().create({ title: 'Concert' } as never, 'key-11', req, res()))).toMatchObject({ id: EVENT, version: 12 });
  });
});
