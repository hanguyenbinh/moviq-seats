import { closeDb } from './db';
import { closeRedis } from './redis';

/** Int project: close the shared test ORM and Redis client after each spec file, so Jest exits. */
afterAll(async () => {
  await closeDb();
  await closeRedis();
});
