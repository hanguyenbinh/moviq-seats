import 'reflect-metadata';
import * as bcrypt from 'bcrypt';
import Redis from 'ioredis';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import { v7 as uuidv7 } from 'uuid';
import { loadConfig } from '../config';
import { EventEntity } from '../events/infrastructure/persistence/event.entity';
import { RegistrationEntity } from '../events/infrastructure/persistence/registration.entity';
import { JwtIssuer } from '../identity/infrastructure/jwt-issuer';
import { UserEntity } from '../identity/infrastructure/persistence/user.entity';
import { ormOptions } from '../shared/infrastructure/db/mikro-orm.config';
import { runMigrations } from '../shared/infrastructure/migrations/runner';
import { eventTitle, planFor, ScenarioPlan, userEmail, validatePlan } from './plan';

const DAY = 24 * 3600_000;
const CONFIRMED_AT_STEP_MS = 1;

export interface UserRecord {
  id: string;
  group: string;
  index: number;
  email: string;
  name: string;
  role: 'USER' | 'ADMIN';
}
export interface EventRecord {
  id: string;
  key: string;
  title: string;
  capacity: number;
  startsAt: Date;
  confirmedCount: number;
  waitlistCount: number;
  nextSeq: number;
  createdBy: string;
}
export interface RegistrationRecord {
  id: string;
  eventId: string;
  userId: string;
  status: 'CONFIRMED' | 'WAITLISTED';
  seq: number;
  confirmedAt: Date | null;
}
export interface Records {
  users: UserRecord[];
  events: EventRecord[];
  registrations: RegistrationRecord[];
}

/**
 * The rows of one scenario, from its plan (R§18). Pre-registered users get `seq` 1.. in the order of the fill (the L1 end
 * state of L2: seats first, then the waitlist), and the event counters and `nextSeq` are the real ones. Pure: `nextId`
 * and `now` are injected.
 */
export function buildRecords(plan: ScenarioPlan, nextId: () => string, now: Date): Records {
  const problems = validatePlan(plan);
  if (problems.length) throw new Error(`invalid plan ${plan.name}: ${problems.join('; ')}`);
  const users: UserRecord[] = [];
  const byGroup = new Map<string, UserRecord[]>();
  for (const g of plan.groups) {
    const list: UserRecord[] = [];
    for (let i = 0; i < g.count; i++) {
      list.push({ id: nextId(), group: g.name, index: i, email: userEmail(g.name, i), name: `Load ${g.name} ${i}`, role: g.role ?? 'USER' });
    }
    byGroup.set(g.name, list);
    users.push(...list);
  }
  const organizer = byGroup.get('organizer')?.[0];
  const events: EventRecord[] = [];
  const registrations: RegistrationRecord[] = [];
  for (const p of plan.events) {
    const event: EventRecord = {
      id: nextId(),
      key: p.key,
      title: eventTitle(p.key),
      capacity: p.capacity,
      startsAt: new Date(now.getTime() + p.startsInDays * DAY),
      confirmedCount: 0,
      waitlistCount: 0,
      nextSeq: 1,
      createdBy: organizer!.id,
    };
    for (const u of byGroup.get(p.confirmed?.group ?? '')?.slice(p.confirmed!.from, p.confirmed!.from + p.confirmed!.count) ?? []) {
      registrations.push({
        id: nextId(),
        eventId: event.id,
        userId: u.id,
        status: 'CONFIRMED',
        seq: event.nextSeq++,
        confirmedAt: new Date(now.getTime() + event.confirmedCount * CONFIRMED_AT_STEP_MS),
      });
      event.confirmedCount++;
    }
    for (const u of byGroup.get(p.waitlisted?.group ?? '')?.slice(p.waitlisted!.from, p.waitlisted!.from + p.waitlisted!.count) ?? []) {
      registrations.push({ id: nextId(), eventId: event.id, userId: u.id, status: 'WAITLISTED', seq: event.nextSeq++, confirmedAt: null });
      event.waitlistCount++;
    }
    events.push(event);
  }
  return { users, events, registrations };
}

export interface DataFile {
  scenario: string;
  createdAt: string;
  /** Password of every load user (`SEED_PASSWORD`, a local demo value); L6 logs in with it. */
  password: string;
  events: { id: string; key: string; capacity: number }[];
  groups: Record<string, { id: string; email: string; token?: string }[]>;
}

/** The file k6 reads with `open()`: events and, per group, `{id, email}` plus `token` for token groups. */
export function buildDataFile(plan: ScenarioPlan, rec: Records, tokens: Map<string, string>, now: Date, password: string): DataFile {
  const groups: DataFile['groups'] = {};
  const withToken = new Set(plan.groups.filter((g) => g.token).map((g) => g.name));
  for (const u of rec.users) {
    (groups[u.group] ??= []).push(withToken.has(u.group) ? { id: u.id, email: u.email, token: tokens.get(u.id) } : { id: u.id, email: u.email });
  }
  return {
    scenario: plan.name,
    createdAt: now.toISOString(),
    password,
    events: rec.events.map((e) => ({ id: e.id, key: e.key, capacity: e.capacity })),
    groups,
  };
}

const BATCH = 500;

/** Persists the records through the ORM in batches: users, then events, then registrations (foreign keys). */
export async function writeRecords(em: EntityManager, rec: Records, passwordHash: string): Promise<void> {
  const flushEvery = async (i: number) => {
    if ((i + 1) % BATCH === 0) await em.flush();
  };
  for (const [i, u] of rec.users.entries()) {
    em.create(UserEntity, { id: u.id, name: u.name, email: u.email, passwordHash, role: u.role });
    await flushEvery(i);
  }
  await em.flush();
  for (const e of rec.events) {
    em.create(EventEntity, {
      id: e.id,
      title: e.title,
      startsAt: e.startsAt,
      capacity: e.capacity,
      confirmedCount: e.confirmedCount,
      waitlistCount: e.waitlistCount,
      nextSeq: e.nextSeq,
      createdBy: e.createdBy,
    });
  }
  await em.flush();
  for (const [i, r] of rec.registrations.entries()) {
    em.create(RegistrationEntity, { id: r.id, eventId: r.eventId, userId: r.userId, status: r.status, seq: r.seq, confirmedAt: r.confirmedAt });
    await flushEvery(i);
  }
  await em.flush();
}

async function main(): Promise<void> {
  const name = process.argv[2] ?? '';
  const plan = planFor(name);
  const config = loadConfig(process.env);
  // The reset empties the DB and Redis: only the load profile may run it (R§18; migrate --reset allows test/e2e/load).
  if (config.nodeEnv !== 'load') throw new Error(`load setup refused for NODE_ENV=${config.nodeEnv}`);
  const password = process.env.SEED_PASSWORD ?? '';
  if (!password) throw new Error('SEED_PASSWORD is required (the L6 logins use it)');
  const dir = process.env.LOAD_DATA_DIR ?? '/load-data';

  await runMigrations(config.databaseUrl, { reset: true });
  const redis = new Redis(config.redisUrl, { maxRetriesPerRequest: 1 });
  const orm = await MikroORM.init(ormOptions(config.databaseUrl, { pool: 'write', size: 2 }));
  try {
    await redis.flushdb();
    const now = new Date();
    const rec = buildRecords(plan, uuidv7, now);
    const hash = await bcrypt.hash(password, 10);
    const issuer = new JwtIssuer(config.jwtSecret);
    const tokenGroups = new Set(plan.groups.filter((g) => g.token).map((g) => g.name));
    const tokens = new Map<string, string>();
    for (const u of rec.users) if (tokenGroups.has(u.group)) tokens.set(u.id, await issuer.issue({ sub: u.id, role: u.role, tv: 1 }));

    await writeRecords(orm.em.fork(), rec, hash);

    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${plan.name}.json`), JSON.stringify(buildDataFile(plan, rec, tokens, now, password)));
    console.log(`setup ${plan.name}: ${rec.users.length} users, ${rec.events.length} events, ${rec.registrations.length} registrations -> ${join(dir, `${plan.name}.json`)}`);
  } finally {
    redis.disconnect();
    await orm.close(true);
  }
}

if (require.main === module) {
  main()
    .then(() => process.exit(0))
    .catch((e: unknown) => {
      console.error(e);
      process.exit(1);
    });
}
