import { ReadScope } from '../../shared/application/unit-of-work';
import { AuditAction } from './audit';

export type DeliveryStatus = 'pending' | 'delivered' | 'dead';
export const DELIVERY_STATUSES: readonly DeliveryStatus[] = ['pending', 'delivered', 'dead'];

/** `/admin/outbox` filters (contracts/api.md §Admin); `from` inclusive and `to` exclusive on the event's `occurred_at` (R§13). */
export interface DeliveryFilters {
  status?: DeliveryStatus;
  consumer?: string;
  type?: string;
  from?: Date;
  to?: Date;
}

/** Keyset of the deliveries list: newest event first (`outbox_id` desc), then `consumer` asc. */
export interface DeliveryKey {
  outboxId: string;
  consumer: string;
}

export interface DeliveryRow {
  outboxId: string;
  consumer: string;
  type: string;
  aggregateId: string;
  occurredAt: Date;
  attempts: number;
  lastError: string | null;
  availableAt: Date;
  deliveredAt: Date | null;
  deadAt: Date | null;
}

export const AUDIT_ACTIONS: readonly AuditAction[] = [
  'USER_CREATE',
  'USER_UPDATE',
  'USER_DISABLE',
  'USER_ENABLE',
  'USER_DELETE',
  'USER_RESET_PASSWORD',
  'EVENT_CREATE',
  'EVENT_UPDATE',
  'EVENT_CANCEL',
  'REGISTRATION_ADD',
  'REGISTRATION_REMOVE',
  'OUTBOX_RETRY',
  'EXPORT',
];

/** `/admin/audit` filters; `from` inclusive and `to` exclusive on `created_at`. */
export interface AuditFilters {
  actorId?: string;
  action?: AuditAction;
  targetType?: string;
  targetId?: string;
  from?: Date;
  to?: Date;
}

/** Keyset of the audit list: `id` desc (uuid v7, so newest first; no timestamp in the key, see PgOpsReads.audit). */
export interface AuditKey {
  id: string;
}

export interface AuditListRow {
  id: string;
  actorId: string;
  /** null when the actor is DELETED. */
  actorName: string | null;
  action: AuditAction;
  targetType: string;
  targetId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  requestId: string;
  createdAt: Date;
}

export interface DashboardEventRow {
  id: string;
  title: string;
  startsAt: Date;
  capacity: number;
  confirmedCount: number;
  waitlistCount: number;
  status: 'SCHEDULED' | 'CANCELLED';
}

export interface ConsumerCounts {
  pending: number;
  dead: number;
}

export interface DeliveryCounts extends ConsumerCounts {
  perConsumer: Record<string, ConsumerCounts>;
}

/** Reads of the dashboard, health, outbox and audit routes (R§20: ORM only, in infrastructure). */
export interface OpsReads {
  /** DELETED users are not counted. */
  userCounts(scope: ReadScope): Promise<{ active: number; disabled: number }>;
  /** Every event, only the columns the dashboard needs. */
  dashboardEvents(scope: ReadScope): Promise<DashboardEventRow[]>;
  registrationCounts(scope: ReadScope): Promise<{ confirmed: number; waitlisted: number }>;
  /** Registrations created in `[from, to)`. */
  registrationsCreatedBetween(scope: ReadScope, from: Date, to: Date): Promise<number>;
  /** Pending = not delivered and not dead; totals over every consumer, `perConsumer` for the given names. */
  deliveryCounts(scope: ReadScope, consumers: readonly string[]): Promise<DeliveryCounts>;
  /** At most `limit` rows after `after`, in keyset order. */
  deliveries(scope: ReadScope, filters: DeliveryFilters, after: DeliveryKey | undefined, limit: number): Promise<DeliveryRow[]>;
  audit(scope: ReadScope, filters: AuditFilters, after: AuditKey | undefined, limit: number): Promise<AuditListRow[]>;
}

export const OPS_READS = Symbol('OpsReads');

/** Redis `INFO memory` as the health route needs it. Throws when Redis does not answer. */
export interface RedisMemoryPort {
  /** `maxBytes` 0 = no limit configured. */
  memory(): Promise<{ usedBytes: number; maxBytes: number }>;
}

export const REDIS_MEMORY = Symbol('RedisMemory');
/** The consumers of data-model.md �outbox_delivery: the `perConsumer` keys of `/admin/health`. */
export const OUTBOX_CONSUMERS: readonly string[] = ['notifications', 'cache-invalidator', 'user-deletion'];
