import { AuthUser } from '../../shared/application/authenticator';
import { UnitOfWork } from '../../shared/application/unit-of-work';
import { DomainError } from '../../shared/domain/domain-error';
import { AttendeeKey } from './list-attendees.query';
import { WaitlistKey } from './list-waitlist.query';
import { EventReads, Page } from './event-reads';
import { ManageReads, ManageUser } from './manage-reads';

export type ManageList = 'attendees' | 'waitlist' | 'promotions';
export type PromotionKey = { id: string };
export type ManageKey = AttendeeKey | WaitlistKey | PromotionKey;

/** One request of the organizer view: the list, the decoded cursor key of that list and the page size. */
export type ManageRequest =
  | { list: 'attendees'; after: AttendeeKey | undefined; limit: number }
  | { list: 'waitlist'; after: WaitlistKey | undefined; limit: number }
  | { list: 'promotions'; after: PromotionKey | undefined; limit: number };

export type ManageItem = Record<string, unknown>;

/** A deleted user is `name: null, deleted: true` (contracts/api.md; R§13); the email is the stored (anonymised) one. */
const who = (u: ManageUser) => ({
  name: u.deleted ? null : u.name,
  ...(u.deleted ? { deleted: true as const } : {}),
  email: u.email,
});

/**
 * GET /events/:id/manage (US6, FR-019): attendees, waitlist or promotion history with emails, for the organizer or an
 * admin. Private and uncached: one snapshot, read straight from the database (R§9 caches only the public pages).
 */
export class GetManageViewQuery {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly manage: ManageReads,
    private readonly reads: EventReads,
  ) {}

  execute(eventId: string, caller: Pick<AuthUser, 'id' | 'role'>, req: ManageRequest): Promise<Page<ManageItem, ManageKey>> {
    return this.uow.readSnapshot(async (s) => {
      const owner = await this.manage.organizerOf(s, eventId);
      if (owner === null) throw new DomainError('NOT_FOUND');
      if (caller.role !== 'ADMIN' && owner !== caller.id) throw new DomainError('NOT_EVENT_OWNER');
      const { limit } = req;
      if (req.list === 'attendees') {
        const rows = await this.manage.attendees(s, eventId, req.after, limit + 1);
        const items = rows.slice(0, limit);
        const last = items[items.length - 1];
        return {
          items: items.map((r) => ({ registrationId: r.registrationId, ...who(r.user), confirmedAt: r.confirmedAt })),
          next: rows.length > limit && last ? { at: last.confirmedAt, id: last.registrationId } : null,
        };
      }
      if (req.list === 'waitlist') {
        const rows = await this.manage.waitlist(s, eventId, req.after?.seq, limit + 1);
        const items = rows.slice(0, limit);
        const base = items.length ? await this.reads.waitlistedBefore(s, eventId, items[0].seq) : 0;
        const last = items[items.length - 1];
        return {
          items: items.map((r, i) => ({ registrationId: r.registrationId, ...who(r.user), position: base + i + 1 })),
          next: rows.length > limit && last ? { seq: last.seq } : null,
        };
      }
      const rows = await this.manage.promotions(s, eventId, req.after?.id, limit + 1);
      const items = rows.slice(0, limit);
      const last = items[items.length - 1];
      return {
        items: items.map((r) => ({ registrationId: r.registrationId, ...who(r.user), reason: r.reason, createdAt: r.createdAt })),
        next: rows.length > limit && last ? { id: last.promotionId } : null,
      };
    });
  }
}
