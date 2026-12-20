import 'reflect-metadata';
import { MikroORM } from '@mikro-orm/postgresql';
import { EventRepository } from './events/application/event.repository';
import { RegistrationRepository } from './events/application/registration.repository';
import { Event } from './events/domain/event';
import { PgEventRepository } from './events/infrastructure/pg-event.repository';
import { PgRegistrationRepository } from './events/infrastructure/pg-registration.repository';
import { PasswordHasher } from './identity/application/password-hasher';
import { UserRepository } from './identity/application/user.repository';
import { Role, User, validatePassword } from './identity/domain/user';
import { BcryptHasher } from './identity/infrastructure/bcrypt-hasher';
import { PgUserRepository } from './identity/infrastructure/pg-user.repository';
import { UserEntity } from './identity/infrastructure/persistence/user.entity';
import { IdGenerator } from './shared/application/id-generator';
import { NO_HOOKS } from './shared/application/hooks';
import { Tx } from './shared/application/unit-of-work';
import { emOf } from './shared/infrastructure/db/em-of';
import { ormOptions } from './shared/infrastructure/db/mikro-orm.config';
import { MikroUnitOfWork } from './shared/infrastructure/db/mikro-unit-of-work';
import { Uuid7Generator } from './shared/infrastructure/uuid7';

const HOUR = 3600_000;
const DAY = 24 * HOUR;

const PEOPLE: ReadonlyArray<{ key: string; name: string; role: Role }> = [
  { key: 'admin', name: 'Admin', role: 'ADMIN' },
  { key: 'organizer', name: 'Organizer', role: 'USER' },
  { key: 'alice', name: 'Alice', role: 'USER' },
  { key: 'bob', name: 'Bob', role: 'USER' },
  { key: 'carol', name: 'Carol', role: 'USER' },
  { key: 'dave', name: 'Dave', role: 'USER' },
  { key: 'erin', name: 'Erin', role: 'USER' },
];

/** The seeded accounts of R§16 (test password: `SEED_PASSWORD`, README). */
export const SEED_EMAILS: readonly string[] = PEOPLE.map((p) => `${p.key}@seats.test`);

export type SeedResult = 'seeded' | 'skipped';

interface SeedDeps {
  users: UserRepository;
  events: EventRepository;
  registrations: RegistrationRepository;
  hasher: PasswordHasher;
  ids: IdGenerator;
}

/**
 * An event and its sign-ups, built through the domain sign-up rule (R§6). `signedUpAt` lies before the start, so a
 * started event ("Morning Standup") can be seeded too: the seed writes through repositories, not use cases (R§16).
 */
function buildEvent(
  d: SeedDeps,
  p: { title: string; startsAt: Date; capacity: number; createdBy: string; signedUpAt: Date; attendees: string[] },
) {
  const event = Event.create({ id: d.ids.next(), title: p.title, startsAt: p.startsAt, capacity: p.capacity, createdBy: p.createdBy });
  const registrations = p.attendees.map(
    (userId) => event.signUp({ registrationId: d.ids.next(), userId, now: p.signedUpAt, active: null }).registration,
  );
  return { event, registrations };
}

async function writeSeed(tx: Tx, d: SeedDeps, password: string, now: Date): Promise<SeedResult> {
  // Runs only on an empty app_user (R§16): any account, seeded or not, means the DB is in use.
  if ((await emOf(tx).count(UserEntity, {})) > 0) return 'skipped';

  const id: Record<string, string> = {};
  for (const p of PEOPLE) {
    const created = User.create({
      id: d.ids.next(),
      name: p.name,
      email: `${p.key}@seats.test`,
      passwordHash: await d.hasher.hash(password),
      preferredLocale: null,
    });
    const user = User.restore({ ...created.snapshot(), role: p.role });
    await d.users.insert(tx, user);
    id[p.key] = user.snapshot().id;
  }

  const at = (ms: number) => new Date(now.getTime() + ms);
  const built = [
    buildEvent(d, {
      title: 'Intro to TypeScript',
      startsAt: at(7 * DAY),
      capacity: 3,
      createdBy: id.organizer,
      signedUpAt: now,
      attendees: [id.alice, id.bob, id.dave, id.erin],
    }),
    buildEvent(d, {
      title: 'Product Demo Night',
      startsAt: at(14 * DAY),
      capacity: 20,
      createdBy: id.organizer,
      signedUpAt: now,
      attendees: [],
    }),
    buildEvent(d, {
      title: 'Morning Standup',
      startsAt: at(-HOUR),
      capacity: 10,
      createdBy: id.organizer,
      signedUpAt: at(-DAY),
      attendees: [id.alice],
    }),
  ];
  for (const { event, registrations } of built) {
    await d.events.insert(tx, event);
    for (const r of registrations) await d.registrations.insert(tx, r);
  }
  return 'seeded';
}

/**
 * Demo seed (R§16; T086): refused when NODE_ENV=production; passwords from `SEED_PASSWORD` (8–72 bytes); one tx, so
 * a failure leaves nothing; dates relative to `now`.
 */
export async function seedDatabase(
  databaseUrl: string,
  opts: { password: string | undefined; nodeEnv: string; now?: Date },
): Promise<SeedResult> {
  if (opts.nodeEnv === 'production') throw new Error('seed refused for NODE_ENV=production');
  try {
    validatePassword(opts.password ?? '');
  } catch {
    throw new Error('SEED_PASSWORD must be 8–72 bytes');
  }
  const password = opts.password as string;
  const orm = await MikroORM.init(ormOptions(databaseUrl, { pool: 'write', size: 1 }));
  try {
    const uow = new MikroUnitOfWork(orm, orm, NO_HOOKS, { deadlockRetries: 0 });
    const deps: SeedDeps = {
      users: new PgUserRepository(),
      events: new PgEventRepository(),
      registrations: new PgRegistrationRepository(),
      hasher: new BcryptHasher(),
      ids: new Uuid7Generator(),
    };
    return await uow.write((tx) => writeSeed(tx, deps, password, opts.now ?? new Date()));
  } finally {
    await orm.close(true);
  }
}
