import { EntityClass } from '@mikro-orm/core';
import { Migrator } from '@mikro-orm/migrations';
import { defineConfig, Options } from '@mikro-orm/postgresql';
import { Migration20261219000000_init } from '../migrations/Migration20261219000000_init';
import { ALL_ENTITIES } from '../persistence/entities';

export interface PoolSettings {
  pool: 'write' | 'read';
  /** Connection `options` timeouts (R§4, R§20); the read pool has no idle-in-tx timeout (CSV export, R§13). */
  lockTimeoutMs?: number;
  statementTimeoutMs?: number;
  idleInTxTimeoutMs?: number;
  /** Pool size override (worker: 5). */
  size?: number;
  /** Test-only entities (probe). */
  extraEntities?: EntityClass<unknown>[];
}

const POOL_SIZE = { write: 20, read: 10 } as const;

/** MikroORM options: entities, migrations, pool size and connection `options` timeouts (R§4, R§20; T025). */
export function ormOptions(databaseUrl: string, settings: PoolSettings = { pool: 'write' }): Options {
  const flags: string[] = [];
  if (settings.lockTimeoutMs !== undefined) flags.push(`-c lock_timeout=${settings.lockTimeoutMs}`);
  if (settings.statementTimeoutMs !== undefined) flags.push(`-c statement_timeout=${settings.statementTimeoutMs}`);
  if (settings.idleInTxTimeoutMs !== undefined) {
    flags.push(`-c idle_in_transaction_session_timeout=${settings.idleInTxTimeoutMs}`);
  }
  return defineConfig({
    clientUrl: databaseUrl,
    entities: [...ALL_ENTITIES, ...(settings.extraEntities ?? [])],
    pool: { min: 0, max: settings.size ?? POOL_SIZE[settings.pool], acquireTimeoutMillis: 10000 },
    driverOptions: flags.length ? { connection: { options: flags.join(' ') } } : {},
    extensions: [Migrator],
    migrations: {
      tableName: 'mikro_orm_migrations',
      migrationsList: [{ name: 'Migration20261219000000_init', class: Migration20261219000000_init }],
      transactional: true,
      allOrNothing: true,
      snapshot: false,
    },
    // The int-test probe table (api/test/support) is not part of the app schema.
    schemaGenerator: { skipTables: ['test_probe'] },
    discovery: { warnWhenNoEntities: false },
    allowGlobalContext: false,
    debug: false,
  });
}
