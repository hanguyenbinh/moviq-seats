import { ReadScope } from '../../shared/application/unit-of-work';

/** A user as the organizer view needs them: the stored name, email and whether the account is deleted (FR-045). */
export interface ManageUser {
  name: string;
  email: string;
  deleted: boolean;
}

export interface ManageAttendeeRow {
  registrationId: string;
  confirmedAt: string;
  user: ManageUser;
}

export interface ManageWaitlistRow {
  registrationId: string;
  seq: number;
  user: ManageUser;
}

export interface ManagePromotionRow {
  promotionId: string;
  registrationId: string;
  reason: string;
  createdAt: string;
  user: ManageUser;
}

/** Read side of `GET /events/:id/manage` (US6): rows with emails. ORM only, in infrastructure (R§20). */
export interface ManageReads {
  /** `event.created_by`, or null when the event does not exist. */
  organizerOf(scope: ReadScope, eventId: string): Promise<string | null>;
  /** CONFIRMED rows by (confirmed_at, id), after the cursor key. */
  attendees(scope: ReadScope, eventId: string, after: { at: string; id: string } | undefined, limit: number): Promise<ManageAttendeeRow[]>;
  /** WAITLISTED rows by seq. */
  waitlist(scope: ReadScope, eventId: string, afterSeq: number | undefined, limit: number): Promise<ManageWaitlistRow[]>;
  /** Promotion rows, newest first (promotion ids are UUIDv7: time ordered), after the cursor id. */
  promotions(scope: ReadScope, eventId: string, afterId: string | undefined, limit: number): Promise<ManagePromotionRow[]>;
}
