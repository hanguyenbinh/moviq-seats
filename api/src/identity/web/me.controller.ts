import { Body, Controller, Get, HttpCode, Patch, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ChangePasswordUseCase } from '../application/change-password.use-case';
import { GetMeUseCase, Me } from '../application/get-me.use-case';
import { LogoutAllUseCase } from '../application/logout-all.use-case';
import { UpdatePreferencesUseCase } from '../application/update-preferences.use-case';
import { Locale } from '../domain/user';
import { AllowWhilePasswordChange } from '../../shared/web/decorators';
import { SeatsRequestFields } from '../../shared/web/request';
import { ChangePasswordDto, PreferencesDto } from './dto';

type AuthedRequest = Request & SeatsRequestFields;

/** `/me*` (contracts/api.md §Auth and me). Every route needs a user; JwtAuthGuard rejects anonymous calls. */
@Controller('me')
export class MeController {
  constructor(
    private readonly getMe: GetMeUseCase,
    private readonly preferences: UpdatePreferencesUseCase,
    private readonly password: ChangePasswordUseCase,
    private readonly logoutAllUseCase: LogoutAllUseCase,
  ) {}

  @Get()
  @AllowWhilePasswordChange()
  me(@Req() req: AuthedRequest): Promise<Me> {
    return this.getMe.execute(req.user!.id);
  }

  @Patch('preferences')
  @AllowWhilePasswordChange()
  updatePreferences(@Body() body: PreferencesDto, @Req() req: AuthedRequest): Promise<{ preferredLocale: Locale; version: number }> {
    return this.preferences.execute({ userId: req.user!.id, preferredLocale: body.preferredLocale });
  }

  @Post('password')
  @HttpCode(200)
  @AllowWhilePasswordChange()
  changePassword(@Body() body: ChangePasswordDto, @Req() req: AuthedRequest): Promise<{ token: string }> {
    return this.password.execute({
      userId: req.user!.id,
      currentPassword: body.currentPassword,
      newPassword: body.newPassword,
      requestId: req.requestId,
    });
  }

  @Post('logout-all')
  @HttpCode(204)
  async logoutAll(@Req() req: AuthedRequest): Promise<void> {
    await this.logoutAllUseCase.execute({ userId: req.user!.id, requestId: req.requestId });
  }
}
