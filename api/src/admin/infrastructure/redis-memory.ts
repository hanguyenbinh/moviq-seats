import type Redis from 'ioredis';
import { RedisMemoryPort } from '../application/ops-reads';

const field = (text: string, name: string): number | undefined => {
  const m = new RegExp(`^${name}:(\\d+)\\s*$`, 'm').exec(text);
  return m ? Number(m[1]) : undefined;
};

/** `INFO memory` of the app's Redis client (R§9: `maxmemory 256mb`, alarm at 80%). */
export class RedisMemory implements RedisMemoryPort {
  constructor(private readonly redis: Pick<Redis, 'info'>) {}

  async memory(): Promise<{ usedBytes: number; maxBytes: number }> {
    const text = await this.redis.info('memory');
    const usedBytes = field(text, 'used_memory');
    if (usedBytes === undefined) throw new Error('INFO memory has no used_memory');
    return { usedBytes, maxBytes: field(text, 'maxmemory') ?? 0 };
  }
}
