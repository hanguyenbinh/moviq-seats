import Redis from 'ioredis';
import { TEST_REDIS_URL } from './env';

let client: Redis | undefined;

/** A separate test-side client to inspect and disturb Redis (T010). */
export function testRedis(): Redis {
  if (!client) client = new Redis(TEST_REDIS_URL, { lazyConnect: false, maxRetriesPerRequest: 1 });
  return client;
}

export async function flush(): Promise<void> {
  await testRedis().flushdb();
}

/** Blocks every client's commands for `ms` (simulates a stalled Redis). */
export async function pause(ms: number): Promise<void> {
  await testRedis().call('CLIENT', 'PAUSE', String(ms), 'ALL');
}

export async function setMaxMemory(bytes: number): Promise<void> {
  await testRedis().config('SET', 'maxmemory', String(bytes));
}

export async function restoreMaxMemory(): Promise<void> {
  await setMaxMemory(256 * 1024 * 1024);
}

export async function closeRedis(): Promise<void> {
  await client?.quit().catch(() => undefined);
  client = undefined;
}
