import { ReadScope } from '../../shared/application/unit-of-work';
import { Role, Status } from '../../identity/domain/user';

export type UserSortField = 'name' | 'email' | 'createdAt';
export const USER_SORT_FIELDS: readonly UserSortField[] = ['name', 'email', 'createdAt'];

/** List filters shared by the users list and its CSV export (contracts/api.md §Admin). */
export interface UserFilters {
  /** ≤ 100 chars; matched literally (LIKE wildcards escaped) against name and email. */
  q?: string;
  role?: Role;
  /** Absent → every status but DELETED. */
  status?: Status;
  /** Inclusive. */
  createdFrom?: Date;
  /** Exclusive. */
  createdTo?: Date;
}

export interface UserSort {
  field: UserSortField;
  dir: 'asc' | 'desc';
}

export interface UserListParams extends UserFilters {
  sort: UserSort;
  page: number;
  pageSize: number;
}

export interface UserListRow {
  id: string;
  name: string;
  email: string;
  role: Role;
  status: Status;
  createdAt: Date;
}

export interface UserDetailRow extends UserListRow {
  preferredLocale: 'en' | 'vi' | null;
  mustChangePassword: boolean;
  detailsVersion: number;
}

export interface UserRegistrationRow {
  id: string;
  eventId: string;
  eventTitle: string;
  status: 'CONFIRMED' | 'WAITLISTED' | 'CANCELLED';
  /** 1-based, WAITLISTED rows only. */
  position?: number;
  createdAt: Date;
}

export interface UserRegistrationParams {
  status?: 'CONFIRMED' | 'WAITLISTED' | 'CANCELLED';
  page: number;
  pageSize: number;
}

/** app_user reads of the admin console (R§20: ORM only, in infrastructure). Every sort ends with `id`. */
export interface UserReads {
  list(scope: ReadScope, params: UserListParams): Promise<{ rows: UserListRow[]; total: number }>;
  /** Rows matching the filters, at most `limit` (CSV probe `LIMIT 50001`, R§13). */
  countUpTo(scope: ReadScope, filters: UserFilters, limit: number): Promise<number>;
  /** One CSV batch: same filters and order as the list, by offset inside the export snapshot. */
  slice(scope: ReadScope, filters: UserFilters, sort: UserSort, offset: number, limit: number): Promise<UserListRow[]>;
  find(scope: ReadScope, id: string): Promise<UserDetailRow | null>;
  /** null when the user does not exist. */
  registrations(scope: ReadScope, userId: string, params: UserRegistrationParams): Promise<{ rows: UserRegistrationRow[]; total: number } | null>;
}

/** Nest injection token of the adapter (module files wire it). */
export const USER_READS = Symbol('UserReads');
