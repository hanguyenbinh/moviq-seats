import * as bcrypt from 'bcrypt';
import { randomUUID } from 'node:crypto';
import { PasswordHasher } from '../application/password-hasher';

/** bcrypt cost 10, async (R§10). */
export const BCRYPT_COST = 10;

export class BcryptHasher implements PasswordHasher {
  constructor(private readonly cost = BCRYPT_COST) {}

  hash(plain: string): Promise<string> {
    return bcrypt.hash(plain, this.cost);
  }

  verify(plain: string, hash: string): Promise<boolean> {
    return bcrypt.compare(plain, hash);
  }

  /** A real hash of a random secret, verified for unknown emails so they take the same time (R§10). */
  dummyHash(): string {
    return bcrypt.hashSync(randomUUID(), this.cost);
  }
}
