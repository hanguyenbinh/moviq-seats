import { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import { isDeadlock } from '../../src/shared/application/transient-errors';
import { ALL_ENTITIES } from '../../src/shared/infrastructure/persistence/entities';
import { TEST_DATABASE_URL } from './env';
import { TestProbeEntity } from './probe/test-probe.entity';

let orm: MikroORM | undefined;

export async function testOrm(): Promise<MikroORM> {
  if (!orm) {
    orm = await MikroORM.init({
      clientUrl: TEST_DATABASE_URL,
      entities: [...ALL_ENTITIES, TestProbeEntity],
      pool: { min: 0, max: 4 },
      debug: false,
      allowGlobalContext: true,
    });
  }
  return orm;
}

/** A fresh EntityManager for factories and assertions (no raw SQL, R§20). */
export async function testEm(): Promise<EntityManager> {
  return (await testOrm()).em.fork();
}

/**
 * Empties every table of the entities (T010). A spec's own relay may be inside a transaction while TRUNCATE takes its
 * locks, and Postgres may pick the TRUNCATE as the deadlock victim (40P01): retry it, the relay's tx then has finished.
 */
export async function resetDb(): Promise<void> {
  const orm = await testOrm();
  for (let attempt = 1; ; attempt++) {
    try {
      await orm.schema.clearDatabase();
      return;
    } catch (e) {
      if (!isDeadlock(e) || attempt >= 5) throw e;
      await new Promise((r) => setTimeout(r, 20 * attempt));
    }
  }
}

export async function closeDb(): Promise<void> {
  await orm?.close(true);
  orm = undefined;
}
