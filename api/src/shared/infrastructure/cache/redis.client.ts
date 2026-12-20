import Redis from 'ioredis';

export const KEY_PREFIX = 'seats:v1:';
export const EPOCH_KEY = `${KEY_PREFIX}epoch`;

/**
 * The app's Redis client. Every reconnect after the first `ready` INCRs the epoch, so nothing cached before an outage
 * is served after it (R§9).
 */
export function createRedis(url: string, onEpochError: (e: unknown) => void = () => undefined): Redis {
  const redis = new Redis(url, { maxRetriesPerRequest: 1, enableAutoPipelining: false });
  let readyOnce = false;
  redis.on('ready', () => {
    if (readyOnce) redis.incr(EPOCH_KEY).catch(onEpochError);
    readyOnce = true;
  });
  redis.on('error', () => undefined);
  return redis;
}
