import { MikroORM } from '@mikro-orm/postgresql';
import { NotImplementedError } from '../../src/shared/domain/not-implemented.error';
import { runMigrations } from '../../src/shared/infrastructure/migrations/runner';
import { TEST_DATABASE_URL } from './env';
import { TestProbeEntity } from './probe/test-probe.entity';

/** Int project setup: migrate seats_test (once T027 exists), then create the probe table of T011 with the ORM. */
export default async function globalSetup(): Promise<void> {
  try {
    await runMigrations(TEST_DATABASE_URL, { reset: true });
  } catch (e) {
    if (!(e instanceof NotImplementedError)) throw e;
  }
  const orm = await MikroORM.init({
    clientUrl: TEST_DATABASE_URL,
    entities: [TestProbeEntity],
    allowGlobalContext: true,
  });
  try {
    // Only the probe entity is known here; safe mode never drops the app's tables.
    await orm.schema.updateSchema({ safe: true, dropTables: false });
  } finally {
    await orm.close(true);
    // Jest copies this process's globals into every test context. MikroORM keeps decorator metadata on globalThis
    // ('mikro-orm-*'), whose Maps belong to this realm and break discovery inside the tests ("incompatible receiver").
    for (const key of Object.keys(globalThis)) {
      if (key.startsWith('mikro-orm-')) delete (globalThis as Record<string, unknown>)[key];
    }
  }
}
