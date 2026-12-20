import { createHash, createHmac } from 'node:crypto';
import { DomainError } from '../domain/domain-error';
import { ERROR_STATUS } from '../domain/error-code';
import { Clock } from './clock';
import { Hooks } from './hooks';
import { Admission, ClaimRow, IdempotencyStore, NewClaim } from './idempotency-store';
import { IdGenerator } from './id-generator';
import { Tx, UnitOfWork } from './unit-of-work';

export interface CommandRequest {
  userId: string;
  /** Raw Idempotency-Key header value (validated by the runner). */
  key: string | undefined;
  method: string;
  route: string;
  /** Path params, normalised query, body and If-Match: hashed with HMAC (R§5). */
  hashInput: unknown;
  /** Per-event FIFO admission (R§3 8b). */
  admissionEventId?: string;
  requestId: string;
}

export interface CommandResult<B = unknown> {
  status: number;
  /** Stored in idempotency_key.response_body: ids only (R§5). */
  stored: B;
  /**
   * The first response, built from rows read inside the effect tx (R§5: after commit nothing changes the answer, and no
   * read pool is needed after COMMIT). Absent: `present(stored)` builds it, as a replay always does.
   */
  body?: unknown;
}

export interface RunResult {
  status: number;
  body: unknown;
  replayed: boolean;
}

export interface CommandRunnerPort {
  run<B>(
    request: CommandRequest,
    effect: (tx: Tx) => Promise<CommandResult<B>>,
    present: (stored: B, status: number) => Promise<unknown>,
  ): Promise<RunResult>;
}

export interface BulkItemResult {
  id: string;
  ok: boolean;
  code?: string;
}

export interface BulkRequest extends CommandRequest {
  action: string;
  ids: string[];
}

export interface BulkCommandRunnerPort {
  /**
   * One outer claim over (action, sorted unique ids); each item in its own tx under the derived key
   * `bulk:` + sha256(outerKey:action:id). A transient item failure stops the run → 503, finished items stay stored (R§5).
   */
  runBulk(request: BulkRequest, item: (id: string, tx: Tx) => Promise<CommandResult>): Promise<RunResult>;
}

export interface CommandRunnerSettings {
  hmacSecret: string;
  leaseMs: number;
  heartbeatMs: number;
}

const DAY_MS = 24 * 3600 * 1000;
const CLAIM_LOOPS = 3;

/** The effect lost its claim (token-guarded COMPLETED changed 0 rows): the whole effect tx rolls back (R§5). */
class LostLease extends Error {
  constructor() {
    super('idempotency lease lost');
    this.name = 'LostLease';
  }
}

type Claimed = { token: string } | { replay: ClaimRow };

/** Canonical JSON (sorted keys) so equal requests hash equal. */
function canonical(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const o = value as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
    .join(',')}}`;
}

/** `Idempotency-Key`: 1–255 visible ASCII; `bulk:` is reserved for derived item keys (R§5). */
export function validateKey(raw: string | undefined): string {
  if (raw === undefined || raw === '') throw new DomainError('IDEMPOTENCY_KEY_REQUIRED');
  if (raw.length > 255 || !/^[\x21-\x7e]+$/.test(raw) || raw.startsWith('bulk:')) {
    throw new DomainError('VALIDATION_FAILED', {}, [{ field: 'Idempotency-Key', rule: 'keyFormat', params: {} }]);
  }
  return raw;
}

const isStoredError = (body: unknown): body is { code: string; params?: Record<string, unknown> } =>
  !!body && typeof body === 'object' && typeof (body as { code?: unknown }).code === 'string';

/**
 * CommandRunner (R§3 step 8, R§5; T031): replay lookup → admission → claim → effect tx with a token-guarded COMPLETED
 * update → release paths. Validation (400) never reaches it; 401 is never stored; after commit nothing changes the answer.
 */
export class CommandRunner implements CommandRunnerPort, BulkCommandRunnerPort {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly store: IdempotencyStore,
    private readonly admission: Admission,
    private readonly hooks: Hooks,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly settings: CommandRunnerSettings,
  ) {}

  private hash(value: unknown): string {
    return createHmac('sha256', this.settings.hmacSecret).update(canonical(value)).digest('hex');
  }

  async run<B>(
    request: CommandRequest,
    effect: (tx: Tx) => Promise<CommandResult<B>>,
    present: (stored: B, status: number) => Promise<unknown>,
  ): Promise<RunResult> {
    const key = validateKey(request.key);
    const hash = this.hash({ method: request.method, route: request.route, input: request.hashInput });
    const existing = await this.store.find(request.userId, key);
    if (existing && this.isReplayable(existing)) return this.replay(existing, hash, request, present);

    const release = request.admissionEventId ? await this.admission.acquire(request.admissionEventId) : () => undefined;
    try {
      const claimed = await this.claim(request, key, hash);
      if ('replay' in claimed) return this.replay(claimed.replay, hash, request, present);
      const result = await this.execute(request.userId, key, claimed.token, effect);
      if ('replay' in result) return this.replay(result.replay, hash, request, present);
      await this.hooks.point('afterCommitBeforeResponse');
      // R§5: a body built inside the tx is the answer; `present` (re-read from the DB) is the replay path.
      const body = 'body' in result ? result.body : await present(result.stored, result.status);
      return { status: result.status, body, replayed: false };
    } finally {
      release();
    }
  }

  private isReplayable(row: ClaimRow): boolean {
    return row.status === 'COMPLETED' && row.expiresAt.getTime() > this.clock.now().getTime();
  }

  private async replay<B>(
    row: ClaimRow,
    hash: string,
    request: CommandRequest,
    present?: (stored: B, status: number) => Promise<unknown>,
  ): Promise<RunResult> {
    if (row.requestHash !== hash) throw new DomainError('IDEMPOTENCY_KEY_MISMATCH');
    const status = row.responseStatus ?? 200;
    if (status >= 400 && isStoredError(row.responseBody)) {
      const { code, params = {} } = row.responseBody;
      return {
        status,
        body: { code, message: code.toLowerCase().replace(/_/g, ' '), params, requestId: request.requestId },
        replayed: true,
      };
    }
    const body = present ? await present(row.responseBody as B, status) : row.responseBody;
    return { status, body, replayed: true };
  }

  private newClaim(request: CommandRequest, key: string, hash: string): NewClaim {
    const now = this.clock.now().getTime();
    return {
      userId: request.userId,
      key,
      method: request.method,
      route: request.route,
      requestHash: hash,
      leaseToken: this.ids.next(),
      lockedUntil: new Date(now + this.settings.leaseMs),
      expiresAt: new Date(now + DAY_MS),
    };
  }

  /** INSERT … ON CONFLICT DO NOTHING, then SELECT: replay / 409 / take-over / loop (R§5). */
  private async claim(request: CommandRequest, key: string, hash: string): Promise<Claimed> {
    for (let i = 0; i < CLAIM_LOOPS; i++) {
      const claim = this.newClaim(request, key, hash);
      if (await this.store.insert(claim)) return { token: claim.leaseToken };
      await this.hooks.point('afterClaimConflict');
      const row = await this.store.find(request.userId, key);
      if (!row) continue; // deleted between insert and select
      if (this.isReplayable(row)) return { replay: row };
      const now = this.clock.now().getTime();
      const live = row.status === 'IN_PROGRESS' && row.lockedUntil.getTime() > now && row.expiresAt.getTime() > now;
      if (live) throw new DomainError('IDEMPOTENCY_IN_PROGRESS');
      if (row.status === 'IN_PROGRESS' && row.requestHash !== hash) throw new DomainError('IDEMPOTENCY_KEY_MISMATCH');
      if (await this.store.takeOver(claim, row.leaseToken)) return { token: claim.leaseToken };
    }
    throw new DomainError('BUSY_RETRY');
  }

  private heartbeat(userId: string, key: string, token: string): () => void {
    const timer = setInterval(() => {
      const until = new Date(this.clock.now().getTime() + this.settings.leaseMs);
      this.store.heartbeat(userId, key, token, until).catch(() => undefined);
    }, this.settings.heartbeatMs);
    timer.unref();
    return () => clearInterval(timer);
  }

  /**
   * Effect tx ending with the token-guarded COMPLETED update; 0 rows → rollback → replay or 409. A domain error (4xx
   * except 401) is stored in a short tx; every other exit deletes the claim (guarded by IN_PROGRESS, CT-29).
   */
  private async execute<B>(
    userId: string,
    key: string,
    token: string,
    effect: (tx: Tx) => Promise<CommandResult<B>>,
  ): Promise<CommandResult<B> | { replay: ClaimRow }> {
    // No heartbeat here: a single command fits in its lease; only long runs (bulk outer claim) renew it (R§5).
    try {
      return await this.uow.write(async (tx) => {
        const r = await effect(tx);
        tx.beforeCommit(async () => {
          if (!(await this.store.complete(tx, userId, key, token, r.status, r.stored))) throw new LostLease();
        });
        return r;
      });
    } catch (e) {
      if (e instanceof LostLease) {
        const row = await this.store.find(userId, key);
        if (row && row.status === 'COMPLETED') return { replay: row };
        throw new DomainError('IDEMPOTENCY_IN_PROGRESS');
      }
      if (e instanceof DomainError && ERROR_STATUS[e.code] < 500 && e.code !== 'UNAUTHENTICATED') {
        await this.storeError(userId, key, token, e);
        throw e;
      }
      await this.store.release(userId, key, token).catch(() => undefined);
      throw e;
    }
  }

  private async storeError(userId: string, key: string, token: string, e: DomainError): Promise<void> {
    try {
      const stored = await this.uow.write((tx) =>
        this.store.complete(tx, userId, key, token, ERROR_STATUS[e.code], { code: e.code, params: e.params }),
      );
      if (stored) return;
    } catch {
      // fall through: the claim is deleted (or expires with its lease if that fails too)
    }
    await this.store.release(userId, key, token).catch(() => undefined);
  }

  /**
   * Bulk (R§5): one outer claim over (action, sorted unique ids); items run one by one under derived keys. A transient
   * item failure stops the run → the outer claim is deleted and the error (503) propagates; finished items stay stored.
   */
  async runBulk(request: BulkRequest, item: (id: string, tx: Tx) => Promise<CommandResult>): Promise<RunResult> {
    const key = validateKey(request.key);
    const ids = [...new Set(request.ids.map((id) => id.toLowerCase()))].sort();
    const hash = this.hash({ method: request.method, route: request.route, action: request.action, ids });
    const existing = await this.store.find(request.userId, key);
    if (existing && this.isReplayable(existing)) return this.replay(existing, hash, request);
    const claimed = await this.claim(request, key, hash);
    if ('replay' in claimed) return this.replay(claimed.replay, hash, request);
    const stopHeartbeat = this.heartbeat(request.userId, key, claimed.token);
    try {
      const results: BulkItemResult[] = [];
      for (const id of ids) results.push(await this.runItem(request, key, id, item));
      const body = { results };
      const stored = await this.uow.write((tx) => this.store.complete(tx, request.userId, key, claimed.token, 200, body));
      if (!stored) throw new DomainError('IDEMPOTENCY_IN_PROGRESS');
      return { status: 200, body, replayed: false };
    } catch (e) {
      await this.store.release(request.userId, key, claimed.token).catch(() => undefined);
      throw e;
    } finally {
      stopHeartbeat();
    }
  }

  private async runItem(
    request: BulkRequest,
    outerKey: string,
    id: string,
    item: (id: string, tx: Tx) => Promise<CommandResult>,
  ): Promise<BulkItemResult> {
    const key = `bulk:${createHash('sha256').update(`${outerKey}:${request.action}:${id}`).digest('hex')}`;
    const hash = this.hash({ action: request.action, id });
    const asResult = (row: ClaimRow): BulkItemResult => {
      if (row.requestHash !== hash) throw new DomainError('IDEMPOTENCY_KEY_MISMATCH');
      const status = row.responseStatus ?? 200;
      if (status < 400) return { id, ok: true };
      return { id, ok: false, code: isStoredError(row.responseBody) ? row.responseBody.code : 'INTERNAL' };
    };
    const existing = await this.store.find(request.userId, key);
    if (existing && this.isReplayable(existing)) return asResult(existing);
    const claimed = await this.claimItem(request, key, hash);
    if ('replay' in claimed) return asResult(claimed.replay);
    try {
      const r = await this.execute(request.userId, key, claimed.token, (tx) => item(id, tx));
      return 'replay' in r ? asResult(r.replay) : { id, ok: r.status < 400 };
    } catch (e) {
      // A lost lease is transient, never an item result: stop the run, the retry replays finished items (R§5).
      if (e instanceof DomainError && e.code === 'IDEMPOTENCY_IN_PROGRESS') throw new DomainError('BUSY_RETRY');
      if (e instanceof DomainError && ERROR_STATUS[e.code] < 500 && e.code !== 'UNAUTHENTICATED') {
        return { id, ok: false, code: e.code };
      }
      throw e;
    }
  }

  /** An item claim held live by another run is transient too (R§5): 503 BUSY_RETRY, not the single route's 409. */
  private async claimItem(request: BulkRequest, key: string, hash: string): ReturnType<CommandRunner['claim']> {
    try {
      return await this.claim(request, key, hash);
    } catch (e) {
      if (e instanceof DomainError && e.code === 'IDEMPOTENCY_IN_PROGRESS') throw new DomainError('BUSY_RETRY');
      throw e;
    }
  }
}
