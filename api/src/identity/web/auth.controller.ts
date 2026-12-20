import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { LoginResult, LoginUseCase } from '../application/login.use-case';
import { AuthResult, RegisterUseCase } from '../application/register.use-case';
import { Public } from '../../shared/web/decorators';
import { IpThrottle } from '../../shared/web/rate-limit/ip-throttle.guard';
import { LoginDto, RegisterDto } from './dto';

/** `/auth/*`: public, ignores Authorization (R§3 step 3); IP limits of R§11. No Idempotency-Key (R§5, R§17). */
@Public()
@Controller('auth')
export class AuthController {
  constructor(
    private readonly registerUseCase: RegisterUseCase,
    private readonly loginUseCase: LoginUseCase,
  ) {}

  @Post('register')
  @HttpCode(201)
  @IpThrottle('register')
  register(@Body() body: RegisterDto): Promise<AuthResult> {
    return this.registerUseCase.execute(body);
  }

  @Post('login')
  @HttpCode(200)
  @IpThrottle('login')
  login(@Body() body: LoginDto, @Req() req: Request): Promise<LoginResult> {
    return this.loginUseCase.execute({ email: body.email, password: body.password, ip: req.ip ?? 'unknown' });
  }
}
