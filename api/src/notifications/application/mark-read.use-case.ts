import { Clock } from '../../shared/application/clock';
import { UnitOfWork } from '../../shared/application/unit-of-work';
import { NotificationRepository } from './notification.repository';

/** POST /notifications/read (R§8): only the caller's rows; foreign or unknown ids change nothing. `ids` null → all. */
export class MarkReadUseCase {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repo: NotificationRepository,
    private readonly clock: Clock,
  ) {}

  execute(input: { userId: string; ids: string[] | null }): Promise<number> {
    return this.uow.write((tx) => this.repo.markRead(tx, input.userId, input.ids, this.clock.now()));
  }
}
