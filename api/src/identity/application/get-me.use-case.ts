import { UnitOfWork } from '../../shared/application/unit-of-work';
import { DomainError } from '../../shared/domain/domain-error';
import { Account } from '../domain/user';
import { UserRepository } from './user.repository';

export interface Me extends Account {
  mustChangePassword: boolean;
}

/** GET /me. */
export class GetMeUseCase {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly users: UserRepository,
  ) {}

  async execute(userId: string): Promise<Me> {
    const u = await this.users.findById(this.uow.read(), userId);
    if (!u) throw new DomainError('UNAUTHENTICATED');
    return { ...u.toAccount(), mustChangePassword: u.snapshot().mustChangePassword };
  }
}
