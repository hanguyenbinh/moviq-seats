import { AdminAuditEntity } from '../../../admin/infrastructure/persistence/admin-audit.entity';
import { EventEntity } from '../../../events/infrastructure/persistence/event.entity';
import { PromotionEntity } from '../../../events/infrastructure/persistence/promotion.entity';
import { RegistrationEntity } from '../../../events/infrastructure/persistence/registration.entity';
import { UserEntity } from '../../../identity/infrastructure/persistence/user.entity';
import { NotificationEntity } from '../../../notifications/infrastructure/persistence/notification.entity';
import { IdempotencyKeyEntity } from './idempotency-key.entity';
import { InboxEntity } from './inbox.entity';
import { JobLeaseEntity } from './job-lease.entity';
import { OutboxDeliveryEntity } from './outbox-delivery.entity';
import { OutboxEventEntity } from './outbox-event.entity';

/** Every entity of data-model.md: the schema source of the generated migration (R§20). */
export const ALL_ENTITIES = [
  UserEntity,
  EventEntity,
  RegistrationEntity,
  PromotionEntity,
  NotificationEntity,
  AdminAuditEntity,
  IdempotencyKeyEntity,
  OutboxEventEntity,
  OutboxDeliveryEntity,
  InboxEntity,
  JobLeaseEntity,
];
