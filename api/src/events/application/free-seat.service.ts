import { ActorClaim, assertActor } from '../../shared/application/actor-check';
import { CachePort } from '../../shared/application/cache';
import { Clock } from '../../shared/application/clock';
import { Hooks } from '../../shared/application/hooks';
import { OutboxWriter } from '../../shared/application/outbox';
import { LockedUser, Tx } from '../../shared/application/unit-of-work';
import { DomainError } from '../../shared/domain/domain-error';
import { CancelledBy, Registration } from '../domain/registration';
import { EventRepository } from './event.repository';
import { PromoteService } from './promote.service';
import { PromotionReason, RegistrationRepository } from './registration.repository';

export interface FreeSeatInput {
  eventId: string;
  /**
   * Self cancel and user deletion find the user's active spot (none → NOT_SIGNED_UP); admin remove names the registration
   * row, scoped to the event (another event's row or an unknown id → NOT_FOUND, a CANCELLED row → NOT_SIGNED_UP, R§6).
   */
  find: { userId: string } | { registrationId: string };
  by: CancelledBy;
  byUserId: string | null;
  /**
   * The caller, re-checked in the user lock batch (R§4; `role` too when given: admin writes); null for a system actor
   * (user-deletion consumer, R§7).
   */
  actor: ActorClaim | null;
  reason: PromotionReason;
  requestId: string;
}

export interface FreeSeatResult {
  cancelledRegistrationId: string;
  /** Whose spot it was and what it was (CONFIRMED or WAITLISTED), for the admin audit row. */
  cancelledUserId: string;
  cancelledStatus: 'CONFIRMED' | 'WAITLISTED';
  promotedRegistrationIds: string[];
  version: number;
}

/**
 * "Free a seat" of R§6 (self cancel now; admin remove and user deletion reuse it). One tx: event lock → candidates
 * (only when a confirmed seat is freed and someone waits) → one FOR SHARE user batch (actor + candidates, id order) →
 * domain → writes → outbox; the event floor is raised after commit (R§9).
 */
export class FreeSeatService {
  constructor(
    private readonly events: EventRepository,
    private readonly registrations: RegistrationRepository,
    private readonly promote: PromoteService,
    private readonly outbox: OutboxWriter,
    private readonly cache: CachePort,
    private readonly clock: Clock,
    private readonly hooks: Hooks,
  ) {}

  async freeSeat(tx: Tx, p: FreeSeatInput): Promise<FreeSeatResult> {
    await tx.lockEvents([p.eventId]);
    const event = await this.events.findById(tx, p.eventId);
    if (!event) throw new DomainError('NOT_FOUND');
    const checkedAt = this.clock.now();
    // R§6 check order; all before any user lock. By id: the row of this event (404), then cancelled → started → CANCELLED row.
    let registration: Registration | null;
    if ('registrationId' in p.find) {
      registration = await this.registrations.findById(tx, p.find.registrationId);
      if (!registration || registration.snapshot().eventId !== p.eventId) throw new DomainError('NOT_FOUND');
      event.assertOpen(checkedAt);
      if (registration.snapshot().status === 'CANCELLED') throw new DomainError('NOT_SIGNED_UP');
    } else {
      event.assertOpen(checkedAt);
      registration = await this.registrations.findActive(tx, p.eventId, p.find.userId);
      if (!registration) throw new DomainError('NOT_SIGNED_UP');
    }

    const cancelledStatus = registration.snapshot().status as 'CONFIRMED' | 'WAITLISTED';
    const frees = cancelledStatus === 'CONFIRMED' && event.snapshot().waitlistCount > 0;
    const candidates = frees ? await this.promote.candidates(tx, p.eventId, 1) : [];
    await this.hooks.point('beforePromotionUserLock');
    const userIds = [...new Set([...(p.actor ? [p.actor.id] : []), ...candidates.map((c) => c.snapshot().userId)])];
    const locked = new Map<string, LockedUser>(userIds.length ? (await tx.lockUserSet(userIds, 'share')).map((u) => [u.id, u]) : []);
    if (p.actor) assertActor(locked.get(p.actor.id), p.actor);
    // The user locks may have waited: "started" is decided on the write, so the clock is read again (R§6).
    const now = this.clock.now();

    const out = event.cancelSpot({
      registration,
      now,
      by: p.by,
      byUserId: p.byUserId,
      candidates: candidates.map((r) => ({ registration: r, userStatus: locked.get(r.snapshot().userId)?.status ?? 'DELETED' })),
    });
    const cancelled = out.cancelled.snapshot();
    const { version } = event.snapshot();
    await this.registrations.save(tx, out.cancelled);
    await this.events.update(tx, event);
    await this.outbox.append(tx, {
      type: 'RegistrationCancelled',
      aggregateType: 'registration',
      aggregateId: cancelled.id,
      data: { eventId: p.eventId, userId: cancelled.userId, reason: p.by },
      aggregateVersion: version,
      correlationId: p.requestId,
    });
    await this.promote.apply(tx, { event, out, reason: p.reason, freedBy: cancelled.id, requestId: p.requestId });
    tx.afterCommit(async () => {
      await this.cache.raiseFloor(`event:${p.eventId}`, version);
    });
    return { cancelledRegistrationId: cancelled.id, cancelledUserId: cancelled.userId, cancelledStatus, promotedRegistrationIds: out.promoted.map((r) => r.snapshot().id), version };
  }
}
