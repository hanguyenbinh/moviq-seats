import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * FR-018: business data (app_user, event, registration, promotion) is never hard-deleted. Retention of outbox, inbox,
 * idempotency keys and notifications is allowed. Migration `down` drops tables and is not a data path.
 */
const BUSINESS_ENTITIES = ['UserEntity', 'EventEntity', 'RegistrationEntity', 'PromotionEntity'];
const BUSINESS_TABLES = ['app_user', 'event', 'registration', 'promotion'];

export function hardDeletes(source: string): string[] {
  const found: string[] = [];
  const e = BUSINESS_ENTITIES.join('|');
  const patterns = [
    new RegExp(`nativeDelete\\(\\s*(${e})\\b`, 'g'),
    new RegExp(`createQueryBuilder\\(\\s*(${e})\\b[^;]*\\.delete\\(`, 'gs'),
    new RegExp(`delete\\s+from\\s+"?(${BUSINESS_TABLES.join('|')})"?\\b`, 'gi'),
  ];
  for (const p of patterns) for (const m of source.matchAll(p)) found.push(m[0]);
  return found;
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === 'migrations' ? [] : files(p);
    return p.endsWith('.ts') && !p.endsWith('.spec.ts') ? [p] : [];
  });
}

describe('no hard delete of business data (FR-018)', () => {
  const src = join(__dirname, '..', '..', 'src');

  it('guard: no file under src deletes app_user, event, registration or promotion rows', () => {
    const offenders = files(src).flatMap((f) => hardDeletes(readFileSync(f, 'utf8')).map((m) => `${relative(src, f)}: ${m}`));
    expect(offenders).toEqual([]);
  });

  it('negative: the detector flags nativeDelete, a query-builder delete and SQL text', () => {
    expect(hardDeletes('em.nativeDelete(RegistrationEntity, { id })')).toHaveLength(1);
    expect(hardDeletes('em.createQueryBuilder(EventEntity).delete().where({ id })')).toHaveLength(1);
    expect(hardDeletes('DELETE FROM app_user WHERE id = 1')).toHaveLength(1);
  });

  it('edge: retention deletes of outbox, inbox, idempotency and notification rows are allowed', () => {
    const allowed = [
      'em.nativeDelete(OutboxEventEntity, { doneAt: { $lt: cutoff } })',
      'em.nativeDelete(InboxEntity, {})',
      'em.nativeDelete(IdempotencyKeyEntity, { expiresAt: { $lt: now } })',
      'em.nativeDelete(NotificationEntity, { createdAt: { $lt: cutoff } })',
    ];
    for (const s of allowed) expect(hardDeletes(s)).toEqual([]);
  });
});
