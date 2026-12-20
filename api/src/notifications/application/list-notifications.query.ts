import { UnitOfWork } from '../../shared/application/unit-of-work';
import { NotificationKey, NotificationRepository, NotificationRow } from './notification.repository';

export interface NotificationPage {
  items: NotificationRow[];
  next: NotificationKey | null;
  unread: number;
  etag: string;
}

/** GET /notifications (R§8): one snapshot for rows, unread and the ETag `"<newest occurred_at>-<newest id>-<unread>"`. */
export class ListNotificationsQuery {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repo: NotificationRepository,
  ) {}

  async execute(userId: string, after: NotificationKey | undefined, limit: number): Promise<NotificationPage> {
    const { rows, summary } = await this.uow.readSnapshot(async (s) => ({
      rows: await this.repo.list(s, userId, after, limit + 1),
      summary: await this.repo.summary(s, userId),
    }));
    const items = rows.slice(0, limit);
    const last = items[items.length - 1];
    const { newest, unread } = summary;
    return {
      items,
      next: rows.length > limit ? { at: last.occurredAt.toISOString(), id: last.id } : null,
      unread,
      etag: newest ? `"${newest.occurredAt.toISOString()}-${newest.id}-${unread}"` : '"0-0-0"',
    };
  }
}
