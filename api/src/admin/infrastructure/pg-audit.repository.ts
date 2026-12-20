import { Tx } from '../../shared/application/unit-of-work';
import { emOf } from '../../shared/infrastructure/db/em-of';
import { AuditRepository, AuditRow } from '../application/audit';
import { AdminAuditEntity } from './persistence/admin-audit.entity';

/** admin_audit through the MikroORM entity (R§20). Insert only: the table is append-only (trigger `admin_audit_no_change`). */
export class PgAuditRepository implements AuditRepository {
  async insert(tx: Tx, row: AuditRow): Promise<void> {
    const em = emOf(tx);
    em.create(AdminAuditEntity, row);
    // Flushed here so "afterAuditInsert" (R§19) really comes after the INSERT.
    await em.flush();
  }
}
