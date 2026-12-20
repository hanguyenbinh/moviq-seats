import 'reflect-metadata';
import { loadConfig } from './config';
import { runMigrations } from './shared/infrastructure/migrations/runner';
import { seedDatabase } from './seed';

const RESET_ALLOWED = ['test', 'e2e', 'load'];

/**
 * Entry of the one-shot compose `migrate` service (R§16; T027): migrations, then the seed (T086).
 * `--reset` drops the schema first and is refused unless NODE_ENV is test, e2e or load.
 */
export async function migrateMain(argv: string[], env: NodeJS.ProcessEnv): Promise<void> {
  const config = loadConfig(env);
  const reset = argv.includes('--reset');
  if (reset && !RESET_ALLOWED.includes(config.nodeEnv)) {
    throw new Error(`migrate --reset refused for NODE_ENV=${config.nodeEnv}`);
  }
  await runMigrations(config.databaseUrl, { reset });
  // The seed is refused in production (R§16), so production runs migrations only.
  if (config.nodeEnv !== 'production') {
    await seedDatabase(config.databaseUrl, { password: env.SEED_PASSWORD, nodeEnv: config.nodeEnv });
  }
}

if (require.main === module) {
  migrateMain(process.argv.slice(2), process.env)
    .then(() => process.exit(0))
    .catch((e: unknown) => {
      console.error(e);
      process.exit(1);
    });
}
