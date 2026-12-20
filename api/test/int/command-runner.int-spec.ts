import { v7 as uuidv7 } from 'uuid';
import { IdempotencyKeyEntity } from '../../src/shared/infrastructure/persistence/idempotency-key.entity';
import { createTestApp, ik, TestApp } from '../support/create-test-app';
import { resetDb, testEm } from '../support/db';
import { insertUser } from '../support/factories';
import { TestProbeEntity } from '../support/probe/test-probe.entity';
import { flush } from '../support/redis';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** T016: CommandRunner (R§3 step 8, R§5) through the probe route. Lease 3 s, admission wait 2 s, 8 holders. */
describe('CommandRunner (idempotency + admission)', () => {
  let t: TestApp;
  let user: string;

  beforeAll(async () => {
    t = await createTestApp({ relay: false, scheduler: false });
  });
  afterAll(async () => t?.close());
  beforeEach(async () => {
    t.hooks.reset();
    t.probe.effectError = undefined;
    t.probe.failItemOnce = undefined;
    await resetDb();
    await flush();
    user = (await insertUser()).id;
  });

  const post = (probeId: string, key?: string, body: object = {}, query = '') => {
    const r = t.http().post(`/api/test/probe/${probeId}${query}`).set('x-test-user', user).send(body);
    return key === undefined ? r : r.set('Idempotency-Key', key);
  };
  const rows = async (key?: string) => (await testEm()).count(TestProbeEntity, key ? { idemKey: key } : {});
  const claim = async (key: string) => (await testEm()).findOne(IdempotencyKeyEntity, { userId: user, key });

  /** Fills the 8 admission slots of `probeId` with requests paused at beforeCommit. */
  const fillAdmission = async (probeId: string) => {
    const pauses = Array.from({ length: 8 }, () => t.hooks.pause('beforeCommit'));
    const pending = pauses.map(() => post(probeId, ik()).then((r) => r));
    await Promise.all(pauses.map((p) => p.reached));
    return { pauses, pending };
  };

  it('happy: first call 201, replay returns the same body with Idempotent-Replayed: true', async () => {
    const probeId = uuidv7();
    const key = ik();
    const first = await post(probeId, key, { value: 'a' });
    expect(first.status).toBe(201);
    expect(first.headers['idempotent-replayed']).toBeUndefined();
    const again = await post(probeId, key, { value: 'a' });
    expect(again.status).toBe(201);
    expect(again.body).toEqual(first.body);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(await rows()).toBe(1);
  });

  it('edge: a replay is served even while admission for that probe is full', async () => {
    const probeId = uuidv7();
    const key = ik();
    expect((await post(probeId, key)).status).toBe(201);
    const { pauses, pending } = await fillAdmission(probeId);
    const started = Date.now();
    const replay = await post(probeId, key);
    expect(replay.status).toBe(201);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(Date.now() - started).toBeLessThan(1000);
    pauses.forEach((p) => p.release());
    await Promise.all(pending);
  });

  it('negative: same key, other body → 422 IDEMPOTENCY_KEY_MISMATCH', async () => {
    const probeId = uuidv7();
    const key = ik();
    await post(probeId, key, { value: 'a' });
    const res = await post(probeId, key, { value: 'b' });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('IDEMPOTENCY_KEY_MISMATCH');
  });

  it('validation: missing key → 400 IDEMPOTENCY_KEY_REQUIRED', async () => {
    const res = await post(uuidv7());
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('validation: a 256-char key → 400; 255 chars accepted', async () => {
    expect((await post(uuidv7(), 'k'.repeat(256))).status).toBe(400);
    expect((await post(uuidv7(), 'k'.repeat(255))).status).toBe(201);
    expect(await claim('k'.repeat(256))).toBeNull();
  });

  it('negative: parallel same key → 409 IDEMPOTENCY_IN_PROGRESS + Retry-After: 1', async () => {
    const probeId = uuidv7();
    const key = ik();
    const p = t.hooks.pause('beforeCommit');
    const first = post(probeId, key).then((r) => r);
    await p.reached;
    const second = await post(probeId, key);
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('IDEMPOTENCY_IN_PROGRESS');
    expect(second.headers['retry-after']).toBe('1');
    p.release();
    expect((await first).status).toBe(201);
    expect(await rows(key)).toBe(1);
  });

  it('edge: expired lease → take-over; the old owner reaching COMPLETED with a stale token is rolled back (CT-20)', async () => {
    const probeId = uuidv7();
    const key = ik();
    const p = t.hooks.pause('beforeCommit');
    const old = post(probeId, key).then((r) => r);
    await p.reached;
    await sleep(3300); // IDEMPOTENCY_LEASE_MS = 3000
    const takeOver = await post(probeId, key);
    expect(takeOver.status).toBe(201);
    p.release();
    const oldRes = await old;
    expect([201, 409]).toContain(oldRes.status);
    if (oldRes.status === 201) expect(oldRes.body).toEqual(takeOver.body);
    expect(await rows(key)).toBe(1);
  }, 15000);

  it('negative: admission timeout → 503 BUSY_RETRY and no claim row', async () => {
    const probeId = uuidv7();
    const { pauses, pending } = await fillAdmission(probeId);
    const key = ik();
    const res = await post(probeId, key);
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('BUSY_RETRY');
    expect(await claim(key)).toBeNull();
    pauses.forEach((p) => p.release());
    await Promise.all(pending);
  }, 15000);

  it('edge: a 503 inside the tx deletes the claim; the retry with the same key succeeds', async () => {
    const probeId = uuidv7();
    const key = ik();
    t.probe.effectError = 'TRANSIENT';
    const res = await post(probeId, key);
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('BUSY_RETRY');
    expect(await claim(key)).toBeNull();
    expect(await rows(key)).toBe(0);
    expect((await post(probeId, key)).status).toBe(201);
    expect(await rows(key)).toBe(1);
  });

  it('happy: a domain error is stored and replayed (effect rolled back)', async () => {
    const probeId = uuidv7();
    const key = ik();
    t.probe.effectError = 'EVENT_STARTED';
    const res = await post(probeId, key);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('EVENT_STARTED');
    const replay = await post(probeId, key);
    expect(replay.status).toBe(409);
    expect(replay.body.code).toBe('EVENT_STARTED');
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(await rows(key)).toBe(0);
    expect((await claim(key))?.status).toBe('COMPLETED');
  });

  it('negative: the hash covers the query and If-Match', async () => {
    const probeId = uuidv7();
    const key = ik();
    expect((await post(probeId, key, {}, '?a=1')).status).toBe(201);
    expect((await post(probeId, key, {}, '?a=2')).status).toBe(422);
    const key2 = ik();
    expect((await post(probeId, key2).set('If-Match', '"1"')).status).toBe(201);
    expect((await post(probeId, key2).set('If-Match', '"2"')).status).toBe(422);
  });

  it('edge: the claim row deleted between insert and select → the loop claims again and succeeds', async () => {
    const probeId = uuidv7();
    const key = ik();
    // The first request throws a transient error once released, so it rolls back and deletes its claim.
    const transient = Object.assign(new Error('lock timeout'), { code: '55P03' });
    const holder = t.hooks.pause('beforeCommit', { throwOnRelease: transient });
    const first = post(probeId, key).then((r) => r);
    await holder.reached;
    const conflict = t.hooks.pause('afterClaimConflict');
    const second = post(probeId, key).then((r) => r);
    await conflict.reached;
    // The first request releases its claim while the second sits between insert and select.
    holder.release();
    expect((await first).status).toBe(503);
    expect(await claim(key)).toBeNull();
    conflict.release();
    expect((await second).status).toBe(201);
    expect(await rows(key)).toBe(1);
  });

  it('edge: admission is FIFO per probe', async () => {
    const probeId = uuidv7();
    // 8 holders take the first 8 pauses; A, B, C each take the next pause when admitted.
    const pauses = Array.from({ length: 11 }, () => t.hooks.pause('beforeCommit'));
    const holders = pauses.slice(0, 8).map(() => post(probeId, ik()).then((r) => r));
    await Promise.all(pauses.slice(0, 8).map((p) => p.reached));
    const done: string[] = [];
    const queued: Array<Promise<unknown>> = [];
    for (const name of ['A', 'B', 'C']) {
      queued.push(
        post(probeId, ik(), { value: name }).then((res) => {
          done.push(name);
          return res;
        }),
      );
      await sleep(150); // A, B, C arrive in this order
    }
    pauses[0].release(); // one slot frees → the first in the queue (A) is admitted
    await pauses[8].reached;
    pauses[8].release();
    await queued[0];
    expect(done).toEqual(['A']);
    await pauses[9].reached; // A's slot → B, not C
    pauses[9].release();
    await queued[1];
    expect(done).toEqual(['A', 'B']);
    await pauses[10].reached;
    pauses[10].release();
    pauses.slice(1, 8).forEach((p) => p.release());
    await Promise.all([...holders, ...queued]);
    expect(done).toEqual(['A', 'B', 'C']);
  }, 15000);

  it('edge: a failure after commit → the retry replays, one test_probe row (CT-28)', async () => {
    const probeId = uuidv7();
    const key = ik();
    t.hooks.failOnce('afterCommitBeforeResponse', new Error('response building failed'));
    const res = await post(probeId, key);
    expect(res.status).toBe(500);
    expect((await claim(key))?.status).toBe('COMPLETED');
    const retry = await post(probeId, key);
    expect(retry.status).toBe(201);
    expect(retry.headers['idempotent-replayed']).toBe('true');
    expect(await rows(key)).toBe(1);
  });

  it('edge: a lost COMMIT acknowledgement → the retry replays, one test_probe row (CT-29)', async () => {
    const probeId = uuidv7();
    const key = ik();
    t.hooks.failOnce('afterCommit', Object.assign(new Error('Connection terminated'), { code: '57P01' }));
    const res = await post(probeId, key);
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect((await claim(key))?.status).toBe('COMPLETED');
    const retry = await post(probeId, key);
    expect(retry.status).toBe(201);
    expect(retry.headers['idempotent-replayed']).toBe('true');
    expect(await rows(key)).toBe(1);
  });

  it('negative: the domain-error store failing → the claim is deleted and the retry runs again', async () => {
    const probeId = uuidv7();
    const key = ik();
    t.probe.effectError = 'EVENT_STARTED';
    // The effect tx throws before COMMIT; the next beforeCommit is the short store tx.
    t.hooks.failOnce('beforeCommit', new Error('store failed'));
    const res = await post(probeId, key);
    expect(res.status).toBeGreaterThanOrEqual(409);
    expect(await claim(key)).toBeNull();
    const retry = await post(probeId, key);
    expect(retry.status).toBe(201);
    expect(retry.headers['idempotent-replayed']).toBeUndefined();
  });

  it('negative: 401 from the effect is never stored', async () => {
    const probeId = uuidv7();
    const key = ik();
    t.probe.effectError = 'UNAUTHENTICATED';
    const res = await post(probeId, key);
    expect(res.status).toBe(401);
    expect(await claim(key)).toBeNull();
    expect((await post(probeId, key)).status).toBe(201);
  });

  it('edge: bulk — a transient item failure → 503; the retry replays finished items and runs the rest', async () => {
    const ids = [uuidv7(), uuidv7(), uuidv7()].sort();
    const key = ik();
    t.probe.failItemOnce = ids[1];
    const bulk = () => t.http().post('/api/test/probe/bulk').set('x-test-user', user).set('Idempotency-Key', key).send({ ids });
    const first = await bulk();
    expect(first.status).toBe(503);
    expect(first.body.code).toBe('BUSY_RETRY');
    expect(await rows(`bulk:${ids[0]}`)).toBe(1);
    expect(await rows()).toBe(1);
    const retry = await bulk();
    expect(retry.status).toBe(200);
    expect(retry.body.results).toEqual(ids.map((id) => ({ id, ok: true })));
    expect(await rows()).toBe(3);
    const replay = await bulk();
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(await rows()).toBe(3);
  });
});
