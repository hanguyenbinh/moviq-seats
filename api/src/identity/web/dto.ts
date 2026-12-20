import { IsIn, IsOptional, IsString } from 'class-validator';
import { Locale } from '../domain/user';

const LOCALES: Locale[] = ['en', 'vi'];

/** Types only here; lengths and formats are domain rules (R§12, `validateRegistration`). */
export class RegisterDto {
  @IsString() name!: string;
  @IsString() email!: string;
  @IsString() password!: string;
  @IsOptional() @IsIn(LOCALES) locale?: Locale;
}

export class LoginDto {
  @IsString() email!: string;
  @IsString() password!: string;
}

export class ChangePasswordDto {
  @IsString() currentPassword!: string;
  @IsString() newPassword!: string;
}

export class PreferencesDto {
  @IsIn(LOCALES) preferredLocale!: Locale;
}
