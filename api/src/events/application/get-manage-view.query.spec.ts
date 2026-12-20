import { UnitOfWork } from '../../shared/application/unit-of-work';
import { DomainError } from '../../shared/domain/domain-error';
import { EventReads } from './event-reads';
import { GetManageViewQuery } from './get-manage-view.query';
import { ManageReads, ManageUser } from './manage-reads';

const live: ManageUser = { name: 'Ann', email: 'ann@seats.test', deleted: false };
const gone: ManageUser = { name: 'Deleted user', email: 'deleted+x@invalid', deleted: true };

function build(o: { owner: string | null; attendees?: number; waitlistBefore?: number }) {
  const calls: string[] = [];
  const manage: ManageReads = {
    organizerOf: async () => o.owner,
    attendees: async (_s, _e, after, limit) => {
      calls.push(`attendees:${after?.id ?? '-'}:${limit}`);
      return Array.from({ length: Math.min(limit, o.attendees ?? 0) }, (_, i) => ({
        registrationId: `r${i}`,
        confirmedAt: `2026-12-20T00:00:0${i}.000Z`,
        user: i === 1 ? gone : live,
      }));
    },
    waitlist: async (_s, _e, afterSeq, limit) => {
      calls.push(`waitlist:${afterSeq ?? '-'}:${limit}`);
      return [{ registrationId: 'w1', seq: 7, user: live }];
    },
    promotions: async (_s, _e, afterId, limit) => {
      calls.push(`promotions:${afterId ?? '-'}:${limit}`);
      return [{ promotionId: 'p1', registrationId: 'r1', reason: 'CANCEL', createdAt: '2026-12-20T00:00:00.000Z', user: gone }];
    },
  };
  const reads = { waitlistedBefore: async () => o.waitlistBefore ?? 0 } as unknown as EventReads;
  const uow = { readSnapshot: (fn: (s: never) => Promise<unknown>) => fn({} as never) } as unknown as UnitOfWork;
  return { query: new GetManageViewQuery(uow, manage, reads), calls };
}

describe('GetManageViewQuery (US6)', () => {
  it('negative: an unknown event → NOT_FOUND, before the owner check, and nothing is listed', async () => {
    const { query, calls } = build({ owner: null });
    await expect(query.execute('e', { id: 'a', role: 'ADMIN' }, { list: 'attendees', after: undefined, limit: 2 })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(calls).toEqual([]);
  });

  it('negative: a USER who is not the organizer → NOT_EVENT_OWNER, nothing is listed; the organizer and an admin pass', async () => {
    const { query, calls } = build({ owner: 'org' });
    const req = { list: 'waitlist', after: undefined, limit: 2 } as const;
    await expect(query.execute('e', { id: 'x', role: 'USER' }, req)).rejects.toEqual(new DomainError('NOT_EVENT_OWNER'));
    expect(calls).toEqual([]);
    await expect(query.execute('e', { id: 'org', role: 'USER' }, req)).resolves.toBeDefined();
    await expect(query.execute('e', { id: 'x', role: 'ADMIN' }, req)).resolves.toBeDefined();
  });

  it('happy: attendees asks for limit + 1; a full page carries the key of its last item; deleted → name null', async () => {
    const { query, calls } = build({ owner: 'org', attendees: 5 });
    const page = await query.execute('e', { id: 'org', role: 'USER' }, { list: 'attendees', after: { at: '2026-12-19T00:00:00.000Z', id: 'r-1' }, limit: 2 });
    expect(calls).toEqual(['attendees:r-1:3']);
    expect(page.items).toEqual([
      { registrationId: 'r0', name: 'Ann', email: 'ann@seats.test', confirmedAt: '2026-12-20T00:00:00.000Z' },
      { registrationId: 'r1', name: null, deleted: true, email: 'deleted+x@invalid', confirmedAt: '2026-12-20T00:00:01.000Z' },
    ]);
    expect(page.next).toEqual({ at: '2026-12-20T00:00:01.000Z', id: 'r1' });
  });

  it('edge: a short attendees page has no next key; an empty one neither', async () => {
    const short = await build({ owner: 'org', attendees: 1 }).query.execute('e', { id: 'org', role: 'USER' }, { list: 'attendees', after: undefined, limit: 2 });
    expect([short.items.length, short.next]).toEqual([1, null]);
    const none = await build({ owner: 'org', attendees: 0 }).query.execute('e', { id: 'org', role: 'USER' }, { list: 'attendees', after: undefined, limit: 2 });
    expect([none.items, none.next]).toEqual([[], null]);
  });

  it('happy: waitlist position = 1 + waitlisted before the first row of the page', async () => {
    const { query, calls } = build({ owner: 'org', waitlistBefore: 4 });
    const page = await query.execute('e', { id: 'org', role: 'USER' }, { list: 'waitlist', after: { seq: 3 }, limit: 5 });
    expect(calls).toEqual(['waitlist:3:6']);
    expect(page).toEqual({ items: [{ registrationId: 'w1', name: 'Ann', email: 'ann@seats.test', position: 5 }], next: null });
  });

  it('happy: promotions list reason and time; the key is the promotion id', async () => {
    const { query, calls } = build({ owner: 'org' });
    const page = await query.execute('e', { id: 'org', role: 'ADMIN' }, { list: 'promotions', after: { id: 'p9' }, limit: 1 });
    expect(calls).toEqual(['promotions:p9:2']);
    expect(page.items).toEqual([
      { registrationId: 'r1', name: null, deleted: true, email: 'deleted+x@invalid', reason: 'CANCEL', createdAt: '2026-12-20T00:00:00.000Z' },
    ]);
    expect(page.next).toBeNull();
  });
});
