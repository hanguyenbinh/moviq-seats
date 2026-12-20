import { Audit, AuditRepository, AuditRow } from '../../../src/admin/application/audit';
import { UserState } from '../../../src/identity/domain/user';
import { User } from '../../../src/identity/domain/user';
import { NO_HOOKS } from '../../../src/shared/application/hooks';
import {
  UserDetailRow,
  UserFilters,
  UserListParams,
  UserListRow,
  UserReads,
  UserRegistrationParams,
  UserRegistrationRow,
  UserSort,
} from '../../../src/admin/application/user-reads';
import { ReadScope, Tx } from '../../../src/shared/application/unit-of-work';
import {
  AdminEventReads,
  EventDetailRow,
  EventFilters,
  EventListParams,
  EventListRow,
  EventRegistrationFilters,
  EventRegistrationParams,
  EventRegistrationRow,
  EventSort,
  PromotionRowRead,
  UserNameRead,
} from '../../../src/admin/application/event-reads';
import { FreeSeatService } from '../../../src/events/application/free-seat.service';
import { PromoteService } from '../../../src/events/application/promote.service';
import { Event, EventState } from '../../../src/events/domain/event';
import { RegistrationState } from '../../../src/events/domain/registration';
import { Hooks, HookPoint } from '../../../src/shared/application/hooks';
import {
  AuditFilters,
  AuditKey,
  AuditListRow,
  DashboardEventRow,
  DeliveryCounts,
  DeliveryFilters,
  DeliveryKey,
  DeliveryRow,
  OpsReads,
  RedisMemoryPort,
} from '../../../src/admin/application/ops-reads';
import { OutboxOps } from '../../../src/shared/application/outbox';
import { FakeEvents, FakeRegistrations } from './events';
import { FakeAuthCache, FakeUsers } from './identity';
import { FakeCache, FakeHasher, FakeIds, FakeOutbox, FakeUnitOfWork, FixedClock } from './index';

/** In-memory admin_audit for admin unit specs. */
export class FakeAuditRepository implements AuditRepository {
  rows: AuditRow[] = [];
  async insert(_tx: Tx, row: AuditRow): Promise<void> {
    this.rows.push(row);
  }
  actions(): string[] {
    return this.rows.map((r) => r.action);
  }
}

/** Ports shared by the admin user use-case specs; the actor `a1` is an ACTIVE ADMIN with token_version 1. */
export class AdminWorld {
  uow = new FakeUnitOfWork();
  users = new FakeUsers();
  outbox = new FakeOutbox();
  authCache = new FakeAuthCache();
  auditRepo = new FakeAuditRepository();
  ids = new FakeIds();
  clock = new FixedClock();
  hasher = new FakeHasher();
  audit = new Audit(this.auditRepo, this.ids, NO_HOOKS);
  actor = { id: 'a1', tokenVersion: 1 };

  constructor() {
    this.user('a1', { role: 'ADMIN' });
  }

  /** Puts a user in the table and in the fake user lock (same state). */
  user(id: string, o: Partial<UserState> = {}): UserState {
    const state: UserState = {
      id,
      name: `Name ${id}`,
      email: `${id}@x.co`,
      passwordHash: 'h',
      role: 'USER',
      status: 'ACTIVE',
      tokenVersion: 1,
      mustChangePassword: false,
      preferredLocale: null,
      detailsVersion: 1,
      version: 1,
      deletedAt: null,
      ...o,
    };
    this.users.put(User.restore(state));
    this.uow.users.set(id, { id, role: state.role, status: state.status, tokenVersion: state.tokenVersion });
    return state;
  }

  /** The locked user ids of the (only) user batch, in call order. */
  batchIds(): string[] {
    return this.uow.lockedUsers[0]?.ids ?? [];
  }
}

/** In-memory UserReads: returns what it was given and records the parameters. */
export class FakeUserReads implements UserReads {
  listCalls: UserListParams[] = [];
  details = new Map<string, UserDetailRow>();
  rows: UserListRow[] = [];
  regs = new Map<string, { rows: UserRegistrationRow[]; total: number }>();
  async list(_scope: ReadScope, params: UserListParams) {
    this.listCalls.push(params);
    return { rows: this.rows, total: this.rows.length + 40 };
  }
  async countUpTo(_scope: ReadScope, _f: UserFilters, limit: number) {
    return Math.min(this.rows.length, limit);
  }
  async slice(_scope: ReadScope, _f: UserFilters, _s: UserSort, offset: number, limit: number) {
    return this.rows.slice(offset, offset + limit);
  }
  async find(_scope: ReadScope, id: string) {
    return this.details.get(id) ?? null;
  }
  async registrations(_scope: ReadScope, userId: string, _p: UserRegistrationParams) {
    return this.regs.get(userId) ?? null;
  }
}

/** Records the test points a use case passes (R§19). */
export class RecordingHooks implements Hooks {
  points: HookPoint[] = [];
  /** Runs when the named point is reached (a concurrent actor's change). */
  onPoint = new Map<HookPoint, () => void>();
  async point(name: HookPoint): Promise<void> {
    this.points.push(name);
    this.onPoint.get(name)?.();
  }
}

/** AdminWorld plus the events side: event and registration tables, cache, promotion and "free a seat". */
export class AdminEventsWorld extends AdminWorld {
  events = new FakeEvents();
  regs = new FakeRegistrations(this.uow.lockLog, this.events);
  cache = new FakeCache();
  hooks = new RecordingHooks();
  promote = new PromoteService(this.regs, this.outbox, this.ids);
  freeSeat = new FreeSeatService(this.events, this.regs, this.promote, this.outbox, this.cache, this.clock, this.hooks);

  /** An event (default: 2 confirmed of 2, nobody waiting, starts tomorrow, version 5 / details_version 3). */
  event(id: string, o: Partial<EventState> = {}): EventState {
    const base = Event.create({ id, createdBy: 'org', title: `Event ${id}`, startsAt: new Date('2026-12-20T10:00:00Z'), capacity: 2 });
    const state: EventState = { ...base.snapshot(), confirmedCount: 2, nextSeq: 3, version: 5, detailsVersion: 3, ...o };
    this.events.rows.set(id, state);
    return state;
  }

  /** A registration row; the user gets a lock row too (ACTIVE USER) unless it exists. */
  reg(id: string, userId: string, status: RegistrationState['status'], seq: number, eventId = 'e1'): void {
    this.regs.rows.set(id, {
      id,
      eventId,
      userId,
      status,
      seq,
      confirmedAt: status === 'CONFIRMED' ? this.clock.now() : null,
      cancelledAt: null,
    });
    if (!this.users.rows.has(userId)) this.user(userId);
  }
}

/** In-memory AdminEventReads: returns what it was given and records the parameters. */
export class FakeAdminEventReads implements AdminEventReads {
  listCalls: Array<{ params: EventListParams; now: Date }> = [];
  rows: EventListRow[] = [];
  details = new Map<string, EventDetailRow>();
  regs = new Map<string, { rows: EventRegistrationRow[]; total: number }>();
  promos = new Map<string, { rows: PromotionRowRead[]; total: number }>();
  names = new Map<string, UserNameRead>();
  async list(_scope: ReadScope, params: EventListParams, now: Date) {
    this.listCalls.push({ params, now });
    return { rows: this.rows, total: this.rows.length + 40 };
  }
  async countUpTo(_scope: ReadScope, _f: EventFilters, _now: Date, limit: number) {
    return Math.min(this.rows.length, limit);
  }
  async slice(_scope: ReadScope, _f: EventFilters, _s: EventSort, _now: Date, offset: number, limit: number) {
    return this.rows.slice(offset, offset + limit);
  }
  async find(_scope: ReadScope, id: string) {
    return this.details.get(id) ?? null;
  }
  async registrations(_scope: ReadScope, eventId: string, _p: EventRegistrationParams) {
    return this.regs.get(eventId) ?? null;
  }
  async countRegistrationsUpTo(_scope: ReadScope, eventId: string, _f: EventRegistrationFilters, limit: number) {
    const r = this.regs.get(eventId);
    return r ? Math.min(r.rows.length, limit) : null;
  }
  async sliceRegistrations(_scope: ReadScope, eventId: string, _f: EventRegistrationFilters, offset: number, limit: number) {
    return (this.regs.get(eventId)?.rows ?? []).slice(offset, offset + limit);
  }
  async promotions(_scope: ReadScope, eventId: string, _p: { page: number; pageSize: number }) {
    return this.promos.get(eventId) ?? null;
  }
  async userNames(_scope: ReadScope, ids: string[]) {
    return new Map(ids.flatMap((id) => (this.names.has(id) ? [[id, this.names.get(id)!] as const] : [])));
  }
  async waitlistPosition(_scope: ReadScope, _eventId: string, seq: number) {
    return seq;
  }
}

/** In-memory OpsReads (dashboard, health, outbox and audit reads): returns what it was given and records the parameters. */
export class FakeOpsReads implements OpsReads {
  users = { active: 0, disabled: 0 };
  events: DashboardEventRow[] = [];
  regs = { confirmed: 0, waitlisted: 0 };
  signups = 0;
  signupRanges: Array<{ from: Date; to: Date }> = [];
  counts: DeliveryCounts = { pending: 0, dead: 0, perConsumer: {} };
  countCalls: string[][] = [];
  countError: Error | undefined;
  deliveryRows: DeliveryRow[] = [];
  deliveryCalls: Array<{ filters: DeliveryFilters; after: DeliveryKey | undefined; limit: number }> = [];
  auditRows: AuditListRow[] = [];
  auditCalls: Array<{ filters: AuditFilters; after: AuditKey | undefined; limit: number }> = [];
  async userCounts(_scope: ReadScope) {
    return this.users;
  }
  async dashboardEvents(_scope: ReadScope) {
    return this.events;
  }
  async registrationCounts(_scope: ReadScope) {
    return this.regs;
  }
  async registrationsCreatedBetween(_scope: ReadScope, from: Date, to: Date) {
    this.signupRanges.push({ from, to });
    return this.signups;
  }
  async deliveryCounts(_scope: ReadScope, consumers: readonly string[]) {
    this.countCalls.push([...consumers]);
    if (this.countError) throw this.countError;
    return this.counts;
  }
  async deliveries(_scope: ReadScope, filters: DeliveryFilters, after: DeliveryKey | undefined, limit: number) {
    this.deliveryCalls.push({ filters, after, limit });
    return this.deliveryRows.slice(0, limit);
  }
  async audit(_scope: ReadScope, filters: AuditFilters, after: AuditKey | undefined, limit: number) {
    this.auditCalls.push({ filters, after, limit });
    return this.auditRows.slice(0, limit);
  }
}

/** Redis `INFO memory` stand-in; `error` makes it throw like a Redis that does not answer. */
export class FakeRedisMemory implements RedisMemoryPort {
  constructor(
    public usedBytes = 0,
    public maxBytes = 0,
    public error?: Error,
  ) {}
  async memory() {
    if (this.error) throw this.error;
    return { usedBytes: this.usedBytes, maxBytes: this.maxBytes };
  }
}

/** OutboxOps whose `resetDeliveryIn` answers a set result and records the calls (the tx proves "same tx"). */
export class FakeOutboxOps implements OutboxOps {
  result: 'reset' | 'not-found' | 'not-failed' = 'reset';
  calls: Array<{ tx: Tx; outboxId: string; consumer: string }> = [];
  async resetDelivery(): Promise<'reset' | 'not-found' | 'not-failed'> {
    throw new Error('the admin retry must run inside its own tx');
  }
  async resetDeliveryIn(tx: Tx, outboxId: string, consumer: string) {
    this.calls.push({ tx, outboxId, consumer });
    return this.result;
  }
  async runRetention(): Promise<number> {
    return 0;
  }
}
