import * as bcrypt from 'bcrypt';
import { EventEntity } from '../../src/events/infrastructure/persistence/event.entity';
import { RegistrationEntity } from '../../src/events/infrastructure/persistence/registration.entity';
import { UserEntity } from '../../src/identity/infrastructure/persistence/user.entity';
import { checkInvariants } from '../../src/load/check-invariants';
import { migrateMain } from '../../src/migrate';
import { SEED_EMAILS, seedDatabase } from '../../src/seed';
import { resetDb, testEm } from '../support/db';
import { TEST_DATABASE_URL } from '../support/env';
import { insertUser } from '../support/factories';

const PASSWORD = 'Passw0rd!seats';
const HOUR = 3600_000;
const DAY = 24 * HOUR;

/** T084: the demo seed of R§16 (repositories, not use cases; dates relative to now; only on an empty app_user). */
describe('seed (R§16)', () => {
  const now = new Date('2026-12-20T09:00:00.000Z');

  beforeEach(async () => {
    await resetDb();
  });

  const counts = async () => {
    const em = await testEm();
    return {
      users: await em.count(UserEntity, {}),
      events: await em.count(EventEntity, {}),
      registrations: await em.count(RegistrationEntity, {}),
    };
  };

  it('happy: an empty DB gets the users, events and registrations of R§16', async () => {
    await expect(seedDatabase(TEST_DATABASE_URL, { password: PASSWORD, nodeEnv: 'test', now })).resolves.toBe('seeded');
    const em = await testEm();

    const users = await em.find(UserEntity, {}, { orderBy: { email: 'asc' } });
    expect(users.map((u) => u.email).sort()).toEqual([...SEED_EMAILS].sort());
    expect(SEED_EMAILS).toEqual([
      'admin@seats.test',
      'organizer@seats.test',
      'alice@seats.test',
      'bob@seats.test',
      'carol@seats.test',
      'dave@seats.test',
      'erin@seats.test',
    ]);
    const byEmail = new Map(users.map((u) => [u.email, u]));
    expect(byEmail.get('admin@seats.test')!.role).toBe('ADMIN');
    for (const u of users.filter((x) => x.email !== 'admin@seats.test')) expect(u.role).toBe('USER');
    for (const u of users) expect(u.status).toBe('ACTIVE');
    // Passwords come from SEED_PASSWORD (bcrypt).
    await expect(bcrypt.compare(PASSWORD, byEmail.get('alice@seats.test')!.passwordHash)).resolves.toBe(true);
    await expect(bcrypt.compare(PASSWORD, byEmail.get('admin@seats.test')!.passwordHash)).resolves.toBe(true);

    const organizer = byEmail.get('organizer@seats.test')!.id;
    const events = await em.find(EventEntity, {});
    const byTitle = new Map(events.map((e) => [e.title, e]));
    expect([...byTitle.keys()].sort()).toEqual(['Intro to TypeScript', 'Morning Standup', 'Product Demo Night']);
    for (const e of events) {
      expect(e.createdBy).toBe(organizer);
      expect(e.status).toBe('SCHEDULED');
    }

    const intro = byTitle.get('Intro to TypeScript')!;
    expect(intro.startsAt.getTime()).toBe(now.getTime() + 7 * DAY);
    expect(intro.capacity).toBe(3);
    const demo = byTitle.get('Product Demo Night')!;
    expect(demo.startsAt.getTime()).toBe(now.getTime() + 14 * DAY);
    expect(demo.capacity).toBe(20);
    const standup = byTitle.get('Morning Standup')!;
    expect(standup.startsAt.getTime()).toBe(now.getTime() - HOUR);
    expect(standup.startsAt.getTime()).toBeLessThan(now.getTime());
    expect(standup.capacity).toBe(10);

    const nameOf = new Map(users.map((u) => [u.id, u.email.split('@')[0]]));
    const regsOf = async (eventId: string) =>
      (await em.find(RegistrationEntity, { eventId }, { orderBy: { seq: 'asc' } })).map((r) => ({
        who: nameOf.get(r.userId),
        status: r.status,
        seq: r.seq,
      }));
    expect(await regsOf(intro.id)).toEqual([
      { who: 'alice', status: 'CONFIRMED', seq: 1 },
      { who: 'bob', status: 'CONFIRMED', seq: 2 },
      { who: 'dave', status: 'CONFIRMED', seq: 3 },
      { who: 'erin', status: 'WAITLISTED', seq: 4 },
    ]);
    expect(await regsOf(standup.id)).toEqual([{ who: 'alice', status: 'CONFIRMED', seq: 1 }]);
    expect(await regsOf(demo.id)).toEqual([]);

    // Counters match the rows; erin is waitlist position 1 (no waitlisted row before her).
    expect([intro.confirmedCount, intro.waitlistCount, intro.nextSeq]).toEqual([3, 1, 5]);
    expect([standup.confirmedCount, standup.waitlistCount, standup.nextSeq]).toEqual([1, 0, 2]);
    expect([demo.confirmedCount, demo.waitlistCount, demo.nextSeq]).toEqual([0, 0, 1]);
    expect(await checkInvariants(await testEm(), now)).toEqual([]);
  });

  it('edge: a second run on a non-empty DB changes nothing', async () => {
    await seedDatabase(TEST_DATABASE_URL, { password: PASSWORD, nodeEnv: 'test', now });
    const before = await counts();
    const hashBefore = (await (await testEm()).findOneOrFail(UserEntity, { email: 'alice@seats.test' })).passwordHash;
    await expect(
      seedDatabase(TEST_DATABASE_URL, { password: 'another-pass-123', nodeEnv: 'test', now: new Date(now.getTime() + DAY) }),
    ).resolves.toBe('skipped');
    expect(await counts()).toEqual(before);
    expect((await (await testEm()).findOneOrFail(UserEntity, { email: 'alice@seats.test' })).passwordHash).toBe(hashBefore);
  });

  it('edge: any existing user (not a seed user) also skips the seed', async () => {
    await insertUser();
    await expect(seedDatabase(TEST_DATABASE_URL, { password: PASSWORD, nodeEnv: 'test', now })).resolves.toBe('skipped');
    expect(await counts()).toEqual({ users: 1, events: 0, registrations: 0 });
  });

  it('negative: refused when NODE_ENV=production, nothing written', async () => {
    await expect(seedDatabase(TEST_DATABASE_URL, { password: PASSWORD, nodeEnv: 'production', now })).rejects.toThrow(
      /production/,
    );
    expect(await counts()).toEqual({ users: 0, events: 0, registrations: 0 });
  });

  it.each([undefined, '', 'short'])('validation: SEED_PASSWORD %p is refused, nothing written', async (password) => {
    await expect(seedDatabase(TEST_DATABASE_URL, { password, nodeEnv: 'test', now })).rejects.toThrow(/SEED_PASSWORD/);
    expect(await counts()).toEqual({ users: 0, events: 0, registrations: 0 });
  });

  it('happy: `migrate --reset` drops the data and reseeds', async () => {
    await insertUser({ email: 'stranger@example.com' });
    await migrateMain(['--reset'], { NODE_ENV: 'test', DATABASE_URL: TEST_DATABASE_URL, SEED_PASSWORD: PASSWORD });
    const em = await testEm();
    const emails = (await em.find(UserEntity, {})).map((u) => u.email).sort();
    expect(emails).toEqual([...SEED_EMAILS].sort());
    expect(await em.count(EventEntity, {})).toBe(3);
    expect(await checkInvariants(em)).toEqual([]);
  });

  it('edge: plain `migrate` on a seeded DB keeps the data', async () => {
    await seedDatabase(TEST_DATABASE_URL, { password: PASSWORD, nodeEnv: 'test', now });
    const before = await counts();
    await migrateMain([], { NODE_ENV: 'test', DATABASE_URL: TEST_DATABASE_URL, SEED_PASSWORD: PASSWORD });
    expect(await counts()).toEqual(before);
  });
});
