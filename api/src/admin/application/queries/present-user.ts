import { UserListRow } from '../user-reads';

/** A deleted user is `name: null, deleted: true` everywhere; the web and the CSV render the localized label (R§13). */
export function presentUser<T extends Pick<UserListRow, 'name' | 'status' | 'createdAt'>>(
  row: T,
): Omit<T, 'name' | 'createdAt'> & { name: string | null; createdAt: string; deleted?: true } {
  const { name, createdAt, ...rest } = row;
  const base = { ...rest, createdAt: createdAt.toISOString() };
  return row.status === 'DELETED' ? { ...base, name: null, deleted: true as const } : { ...base, name };
}
