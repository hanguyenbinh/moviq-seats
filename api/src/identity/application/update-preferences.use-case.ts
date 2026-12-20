import { UnitOfWork } from '../../shared/application/unit-of-work';
import { DomainError } from '../../shared/domain/domain-error';
import { Locale } from '../domain/user';
import { UserRepository } from './user.repository';

/** PATCH /me/preferences (R§15): does not change details_version and is not an auth field. */
export class UpdatePreferencesUseCase {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly users: UserRepository,
  ) {}

  async execute({ userId, preferredLocale }: { userId: string; preferredLocale: Locale }): Promise<{ preferredLocale: Locale; version: number }> {
    return this.uow.write(async (tx) => {
      await tx.lockUserSet([userId], 'update');
      const u = await this.users.findById(tx, userId);
      if (!u) throw new DomainError('UNAUTHENTICATED');
      u.setPreferredLocale(preferredLocale);
      await this.users.save(tx, u);
      return { preferredLocale, version: u.snapshot().version };
    });
  }
}
