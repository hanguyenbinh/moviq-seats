import { Tx } from './unit-of-work';

export type OutboxType =
  | 'EventCreated'
  | 'EventUpdated'
  | 'EventCancelled'
  | 'RegistrationConfirmed'
  | 'RegistrationWaitlisted'
  | 'RegistrationCancelled'
  | 'RegistrationPromoted'
  | 'UserUpdated'
  | 'UserDeleted'
  | 'ProbeHappened';

export interface OutboxMessage {
  type: OutboxType;
  aggregateType: string;
  aggregateId: string;
  /** Ids, versions and codes only — never names, emails or passwords (R§7). */
  data: Record<string, unknown>;
  aggregateVersion: number;
  correlationId: string;
}

/** Writes outbox_event + one outbox_delivery per subscribed consumer in the caller's tx (R§7). */
export interface OutboxWriter {
  append(tx: Tx, message: OutboxMessage): Promise<void>;
}

export interface DeliveredEvent {
  outboxId: string;
  type: OutboxType;
  aggregateType: string;
  aggregateId: string;
  payload: { v: number; data: Record<string, unknown>; meta: { correlationId: string; aggregateVersion: number } };
  occurredAt: Date;
}

/** A consumer answers 'done' (ack) or 'continue' (re-lease at once, attempts unchanged). Throwing = failure. */
export interface Consumer {
  readonly name: string;
  /** 8-attempt consumers die after 8 failures; long-lived ones after 24 h of failure (R§7). */
  readonly deadRule: 'attempts' | 'duration';
  handle(event: DeliveredEvent): Promise<'done' | 'continue'>;
}

/** Operations on stored deliveries (R§7): admin retry and retention. */
export interface OutboxOps {
  /** Dead delivery → pending again: `dead_at`, `first_failed_at` cleared, `done_at = NULL`, `pending + 1` (CT-18). */
  resetDelivery(outboxId: string, consumer: string): Promise<'reset' | 'not-found' | 'not-failed'>;
  /** Same reset inside the caller's tx (admin retry: the audit row commits or rolls back with it, FR-034). */
  resetDeliveryIn(tx: Tx, outboxId: string, consumer: string): Promise<'reset' | 'not-found' | 'not-failed'>;
  /**
   * Deletes events with `done_at` older than 7 days and no dead delivery (CT-23), batch by batch until a short batch,
   * the time budget or `signal` (lease lost) ends the run; returns the count.
   */
  runRetention(now?: Date, opts?: { signal?: AbortSignal; budgetMs?: number }): Promise<number>;
}
