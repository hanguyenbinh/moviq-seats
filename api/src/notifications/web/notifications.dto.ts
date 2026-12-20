import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsOptional, IsUUID } from 'class-validator';
import { CanonicalUuid } from '../../shared/web/uuid-transform';

/** `ids` absent → every unread row of the caller; present → 1–100 unique uuids (`[]` → 400; R§8, R§12). */
export class MarkReadDto {
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ArrayUnique() @CanonicalUuid() @IsUUID('all', { each: true }) ids?: string[];
}
