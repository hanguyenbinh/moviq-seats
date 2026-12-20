import { UnitOfWork } from '../../shared/application/unit-of-work';
import { EventCachePort, EventReads } from './event-reads';
import { ListAttendeesQuery } from './list-attendees.query';
import { ListWaitlistQuery } from './list-waitlist.query';

const uow = { readSnapshot: (fn: (s: never) => Promise<unknown>) => fn({} as never) } as unknown as UnitOfWork;
const cache = {
  summary: async (_id: string, load: () => Promise<unknown>) => ({ data: { version: 1 }, ...(await load() as object) }),
  page: async (_id: string, _v: number, _k: string, _c: string, load: () => Promise<unknown>) => load(),
} as unknown as EventCachePort;
const reads = {
  summary: async () => ({ version: 1 }),
  attendees: async () => [
    { name: 'Ann', confirmedAt: '2026-12-01T00:00:00.000Z', registrationId: 'r1' },
    { name: null, deleted: true, confirmedAt: '2026-12-02T00:00:00.000Z', registrationId: 'r2' },
  ],
  waitlist: async () => [
    { name: 'Ann', seq: 1 },
    { name: null, deleted: true, seq: 2 },
  ],
  waitlistedBefore: async () => 0,
} as unknown as EventReads;

/** Review finding A3: the public lists carry the contract shape of a deleted user. */
describe('public lists: deleted user', () => {
  it('attendees → {name:null, deleted:true}', async () => {
    const page = await new ListAttendeesQuery(uow, reads, cache).execute('e', { after: undefined, raw: '-' }, 10);
    expect(page.items).toEqual([{ name: 'Ann' }, { name: null, deleted: true }]);
  });

  it('waitlist → {name:null, deleted:true, position}', async () => {
    const page = await new ListWaitlistQuery(uow, reads, cache).execute('e', { after: undefined, raw: '-' }, 10);
    expect(page.items).toEqual([
      { name: 'Ann', position: 1 },
      { name: null, deleted: true, position: 2 },
    ]);
  });
});
