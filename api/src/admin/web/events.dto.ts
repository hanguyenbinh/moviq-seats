import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsDefined, IsOptional, IsUUID } from 'class-validator';
import { CanonicalUuid } from '../../shared/web/uuid-transform';

/** Presence and types only here; lengths, bounds and formats are domain rules (R§12, `validateNewEvent`). */
export class AdminCreateEventDto {
  @IsDefined() title!: unknown;
  @IsDefined() startsAt!: unknown;
  @IsDefined() capacity!: unknown;
  @CanonicalUuid() @IsUUID('all') organizerId!: string;
}

/** At least one field is a domain rule (`validateEventPatch`). */
export class UpdateEventDto {
  @IsOptional() title?: unknown;
  @IsOptional() startsAt?: unknown;
  @IsOptional() capacity?: unknown;
}

/** `ids` 1–50 unique uuids (R§12, events bulk). */
export class BulkCancelEventsDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @ArrayUnique() @CanonicalUuid() @IsUUID('all', { each: true }) ids!: string[];
}

export class AddRegistrationDto {
  @CanonicalUuid() @IsUUID('all') userId!: string;
}

/** `registrationIds` 1–100 unique uuids (R§12). */
export class BulkRemoveRegistrationsDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ArrayUnique() @CanonicalUuid() @IsUUID('all', { each: true }) registrationIds!: string[];
}
