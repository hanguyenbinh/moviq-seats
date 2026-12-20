import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsIn, IsOptional, IsString, IsUUID } from 'class-validator';
import { CanonicalUuid } from '../../shared/web/uuid-transform';

const ROLES = ['USER', 'ADMIN'] as const;

/** Types only here; lengths and formats are domain rules (R§12, `validateRegistration`). */
export class CreateUserDto {
  @IsString() name!: string;
  @IsString() email!: string;
  @IsIn(ROLES) role!: 'USER' | 'ADMIN';
  @IsString() temporaryPassword!: string;
}

/** At least one field is a domain rule (`validateProfile`). */
export class UpdateUserDto {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsString() email?: string;
  @IsOptional() @IsIn(ROLES) role?: 'USER' | 'ADMIN';
}

export class ResetPasswordDto {
  @IsString() temporaryPassword!: string;
}

/** `ids` 1–100 unique uuids (R§12). */
export class BulkUsersDto {
  @IsIn(['disable', 'enable', 'delete']) action!: 'disable' | 'enable' | 'delete';
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ArrayUnique() @IsUUID('all', { each: true }) @CanonicalUuid() ids!: string[];
}
