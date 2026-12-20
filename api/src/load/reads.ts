import { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import { loadConfig } from '../config';
import { EventEntity } from '../events/infrastructure/persistence/event.entity';
import { RegistrationEntity, RegistrationStatus } from '../events/infrastructure/persistence/registration.entity';
import { UserEntity } from '../identity/infrastructure/persistence/user.entity';
import { ormOptions } from '../shared/infrastructure/db/mikro-orm.config';
import { parseUserEmail } from './plan';

export interface EventCounters {
  id: string;
  capacity: number;
  confirmedCount: number;
  waitlistCount: number;
}

/** One registration of a load user (`group` and `index` come from the setup email, `plan.ts`). */
export interface Row {
  id: string;
  userId: string;
  group: string;
  index: number;
  status: RegistrationStatus;
  seq: number;
}

/** The event with `title` and every registration row on it (any status), read through the ORM (R§20). */
export async function readEvent(root: EntityManager, title: string): Promise<{ event: EventCounters; rows: Row[] }> {
  const em = root.fork();
  const events = await em.find(EventEntity, { title });
  if (events.length !== 1) throw new Error(`expected exactly one event titled "${title}", found ${events.length}`);
  const e = events[0];
  const regs = await em.find(RegistrationEntity, { eventId: e.id });
  const users = new Map((await em.find(UserEntity, { id: { $in: [...new Set(regs.map((r) => r.userId))] } }, { fields: ['id', 'email'] })).map((u) => [u.id, u.email]));
  const rows: Row[] = regs.map((r) => {
    const who = parseUserEmail(users.get(r.userId) ?? '');
    return { id: r.id, userId: r.userId, group: who?.group ?? '?', index: who?.index ?? -1, status: r.status, seq: r.seq };
  });
  return { event: { id: e.id, capacity: e.capacity, confirmedCount: e.confirmedCount, waitlistCount: e.waitlistCount }, rows };
}

/** Runs `check` against a fresh ORM, prints one line per violation and sets the exit code (the `require.main` entries). */
export function runCheck(label: string, check: (em: EntityManager) => Promise<string[]>): void {
  (async () => {
    const orm = await MikroORM.init(ormOptions(loadConfig(process.env).databaseUrl, { pool: 'write', size: 2 }));
    try {
      const found = await check(orm.em.fork());
      found.forEach((v) => console.log(v));
      console.log(`${label}: ${found.length} violations`);
      process.exitCode = found.length ? 1 : 0;
    } finally {
      await orm.close(true);
    }
  })().catch((e: unknown) => {
    console.error(e);
    process.exit(1);
  });
}
