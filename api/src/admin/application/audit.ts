import { Hooks } from '../../shared/application/hooks';
import { IdGenerator } from '../../shared/application/id-generator';
import { Tx } from '../../shared/application/unit-of-work';

/** Same set as the `admin_audit.action` column (data-model.md admin_audit). */
export type AuditAction =
  | 'USER_CREATE'
  | 'USER_UPDATE'
  | 'USER_DISABLE'
  | 'USER_ENABLE'
  | 'USER_DELETE'
  | 'USER_RESET_PASSWORD'
  | 'EVENT_CREATE'
  | 'EVENT_UPDATE'
  | 'EVENT_CANCEL'
  | 'REGISTRATION_ADD'
  | 'REGISTRATION_REMOVE'
  | 'OUTBOX_RETRY'
  | 'EXPORT';

export interface AuditEntry {
  actorId: string;
  action: AuditAction;
  targetType: string;
  targetId: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  requestId: string;
}

export interface AuditRow extends Required<Omit<AuditEntry, 'before' | 'after'>> {
  id: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

/** admin_audit access (R§20: ORM only, in infrastructure). Append-only. */
export interface AuditRepository {
  insert(tx: Tx, row: AuditRow): Promise<void>;
}

export const REDACTED = '<redacted>';

const SECRET_KEYS = new Set(['name', 'email', 'password', 'passwordHash', 'temporaryPassword', 'newPassword', 'currentPassword']);

function redactValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactValue);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, SECRET_KEYS.has(k) ? REDACTED : redactValue(v)]),
    );
  }
  return value;
}

/** Name, email and every password field become `"<redacted>"` (data-model.md admin_audit), at any depth. */
export function redact(value: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  return value == null ? null : (redactValue(value) as Record<string, unknown>);
}

/** One audit row in the action's own tx (R§13); `before` / `after` never hold a password, hash, name or email. */
export class Audit {
  constructor(
    private readonly repo: AuditRepository,
    private readonly ids: IdGenerator,
    private readonly hooks: Hooks,
  ) {}

  async record(tx: Tx, entry: AuditEntry): Promise<void> {
    await this.repo.insert(tx, {
      id: this.ids.next(),
      actorId: entry.actorId,
      action: entry.action,
      targetType: entry.targetType,
      targetId: entry.targetId,
      before: redact(entry.before),
      after: redact(entry.after),
      requestId: entry.requestId,
    });
    // R§19: a failure here must leave no audit row and no effect (FR-034): the whole tx rolls back.
    await this.hooks.point('afterAuditInsert');
  }
}
