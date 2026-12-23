import { Body, Controller, Get, HttpCode, Patch, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, Public } from '../../common/auth/decorators';
import { RequestUser } from '../../common/auth/request-user';
import { ApplyDto, ChangePasswordDto, CodeOnlyDto, DeleteAccountDto, EmailOnlyDto, RefreshTokenDto, ForgotPasswordDto, LoginDto, RegisterDto, ResetPasswordDto, UpdateProfileDto, VerifyEmailDto } from './auth.dto';
import { AuthService } from './auth.service';
import { AccountDeletionService } from './account-deletion.service';

@Controller()
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly deletion: AccountDeletionService) {}

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('auth/register')
  register(@Body() dto: RegisterDto) {
    return this.auth.register(dto);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('auth/login')
  @HttpCode(200)
  login(@Body() dto: LoginDto) {
    return this.auth.login(dto);
  }

  /** Mobile app: new access + refresh token for a live refresh token (the old one is spent). */
  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('auth/refresh')
  @HttpCode(200)
  refresh(@Body() dto: RefreshTokenDto) {
    return this.auth.refresh(dto.refreshToken);
  }

  /** Mobile app sign-out: the refresh token (and every rotation of it) stops working. */
  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('auth/logout')
  @HttpCode(204)
  async logout(@Body() dto: RefreshTokenDto) {
    await this.auth.logout(dto.refreshToken);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('auth/verify-email')
  @HttpCode(200)
  verifyEmail(@Body() dto: VerifyEmailDto) {
    return this.auth.verifyEmail(dto);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('auth/resend-verification')
  @HttpCode(200)
  resend(@Body() dto: EmailOnlyDto) {
    return this.auth.resendVerification(dto.email);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('auth/forgot-password')
  @HttpCode(200)
  forgot(@Body() dto: ForgotPasswordDto) {
    return this.auth.forgotPassword(dto);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('auth/reset-password')
  @HttpCode(204)
  async reset(@Body() dto: ResetPasswordDto) {
    await this.auth.resetPassword(dto);
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('auth/me/email/send-code')
  @HttpCode(200)
  sendMyCode(@CurrentUser() user: RequestUser) {
    return this.auth.sendMyVerification(user);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('auth/me/email/verify')
  @HttpCode(200)
  verifyMine(@CurrentUser() user: RequestUser, @Body() dto: CodeOnlyDto) {
    return this.auth.verifyMyEmail(user, dto.code);
  }

  @Get('auth/me')
  me(@CurrentUser() user: RequestUser) {
    return this.auth.me(user);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Patch('auth/me')
  updateProfile(@CurrentUser() user: RequestUser, @Body() dto: UpdateProfileDto) {
    return this.auth.updateProfile(user, dto);
  }

  /** What would stop this account being deleted right now (only mandal admin, money due…). */
  @Get('auth/me/deletion-check')
  deletionCheck(@CurrentUser() user: RequestUser) {
    return this.deletion.check(user);
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('auth/me/delete')
  @HttpCode(200)
  deleteAccount(@CurrentUser() user: RequestUser, @Body() dto: DeleteAccountDto) {
    return this.deletion.delete(user, dto.password);
  }

  @Post('auth/logout-other-devices')
  @HttpCode(200)
  logoutOthers(@CurrentUser() user: RequestUser) {
    return this.auth.logoutOtherDevices(user);
  }

  @Post('auth/change-password')
  @HttpCode(200)
  changePassword(@CurrentUser() user: RequestUser, @Body() dto: ChangePasswordDto) {
    return this.auth.changePassword(user, dto);
  }

  @Post('volunteer-applications')
  apply(@CurrentUser() user: RequestUser, @Body() dto: ApplyDto) {
    return this.auth.apply(user, dto);
  }

  @Get('me/applications')
  myApplications(@CurrentUser() user: RequestUser) {
    return this.auth.myApplications(user);
  }
}
