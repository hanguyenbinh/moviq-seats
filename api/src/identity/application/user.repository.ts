import { ReadScope, Tx } from '../../shared/application/unit-of-work';
import { User } from '../domain/user';

/** app_user access (R§20: ORM only, in infrastructure). */
export interface UserRepository {
  /** Case-insensitive match on `lower(email)`; any status. */
  findByEmail(scope: ReadScope, email: string): Promise<User | null>;
  findById(scope: ReadScope, id: string): Promise<User | null>;
  /** Throws DomainError(EMAIL_TAKEN) when `lower(email)` already exists. */
  insert(tx: Tx, user: User): Promise<void>;
  /** Writes the aggregate; throws DomainError(EMAIL_TAKEN) when a changed email collides on `lower(email)`. */
  save(tx: Tx, user: User): Promise<void>;
  /** Ids of every ADMIN row (any status), for the last-admin lock batch (R§4). */
  adminIds(scope: ReadScope): Promise<string[]>;
}
