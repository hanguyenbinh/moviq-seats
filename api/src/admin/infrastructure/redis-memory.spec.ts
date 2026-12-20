import { RedisMemory } from './redis-memory';

const info = (text: string) => new RedisMemory({ info: async () => text } as never);

describe('RedisMemory (INFO memory)', () => {
  it('happy: used_memory and maxmemory from the INFO text (CRLF lines)', async () => {
    expect(await info('# Memory\r\nused_memory:1024\r\nused_memory_human:1K\r\nmaxmemory:268435456\r\nmaxmemory_human:256.00M\r\n').memory()).toEqual({
      usedBytes: 1024,
      maxBytes: 268435456,
    });
  });

  it('edge: a reply without a maxmemory line counts as no limit', async () => {
    expect(await info('used_memory:7\r\n').memory()).toEqual({ usedBytes: 7, maxBytes: 0 });
  });

  it('edge: maxmemory 0 means no limit', async () => {
    expect(await info('used_memory:5\r\nmaxmemory:0\r\n').memory()).toEqual({ usedBytes: 5, maxBytes: 0 });
  });

  it('negative: a reply without used_memory is an error (health shows Redis down)', async () => {
    await expect(info('# Memory\r\n').memory()).rejects.toThrow('used_memory');
  });

  it('negative: a client error passes through', async () => {
    const r = new RedisMemory({ info: async () => Promise.reject(new Error('down')) } as never);
    await expect(r.memory()).rejects.toThrow('down');
  });
});
