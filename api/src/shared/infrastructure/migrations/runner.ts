import { MikroORM } from '@mikro-orm/postgresql';
import { ormOptions } from '../db/mikro-orm.config';

async function withOrm<T>(databaseUrl: string, fn: (orm: MikroORM) => Promise<T>): Promise<T> {
  const orm = await MikroORM.init(ormOptions(databaseUrl, { pool: 'write', size: 1 }));
  try {
    return await fn(orm);
  } finally {
    await orm.close(true);
  }
}

/**
 * Runs pending migrations (R§16): the one-shot compose `migrate` service is the only runner, so no lock is taken (R§20).
 * `reset` drops the app tables and the migrations table first (callers allow it only for test, e2e and load).
 */
export async function runMigrations(databaseUrl: string, opts: { reset?: boolean } = {}): Promise<void> {
  await withOrm(databaseUrl, async (orm) => {
    if (opts.reset) await orm.schema.dropSchema({ dropMigrationsTable: true });
    await orm.getMigrator().up();
  });
}

/** Rolls back every migration (tests: up → down → up). */
export async function rollbackAll(databaseUrl: string): Promise<void> {
  await withOrm(databaseUrl, async (orm) => {
    await orm.getMigrator().down({ to: 0 });
  });
}
