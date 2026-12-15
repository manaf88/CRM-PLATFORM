import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';

import type { CookieOptions, Request, Response } from 'express';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { AuthService } from './auth.service';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { LoginDto } from './dto/login.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { PasswordResetService } from './password-reset.service';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import type { RequestUser } from './types/request-user.type';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly passwordResetService: PasswordResetService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Answers 200 whether or not the address has an account, so the endpoint
   * cannot be used to find out who has one. Throttled hard for the same
   * reason: it sends email to an address the caller chose.
   */
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @Post('forgot-password')
  forgotPassword(@Body() dto: ForgotPasswordDto) {
    return this.passwordResetService.requestReset(dto);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @Post('reset-password')
  resetPassword(@Body() dto: ResetPasswordDto) {
    return this.passwordResetService.resetPassword(dto);
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('login')
  async login(
    @Body() dto: LoginDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.authService.login(dto);

    this.setRefreshTokenCookie(
      response,
      result.refreshToken,
      result.refreshTokenExpiresAt,
    );

    return {
      user: result.user,
      accessToken: result.accessToken,
    };
  }

  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('refresh')
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const refreshToken = this.refreshCookieOf(request);

    if (!refreshToken) {
      throw new UnauthorizedException('Missing refresh token');
    }

    const result = await this.authService.refresh(refreshToken);

    this.setRefreshTokenCookie(
      response,
      result.refreshToken,
      result.refreshTokenExpiresAt,
    );

    return {
      user: result.user,
      accessToken: result.accessToken,
    };
  }

  /**
   * Ends the session of this browser. Works with the refresh cookie alone (an
   * expired access token must not stop anybody signing out) or with the
   * access token alone, and always clears the cookie. Requests from other
   * sites never reach it: CORS refuses any origin but the frontend's.
   */
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('logout')
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    await this.authService.logout({
      refreshToken: this.refreshCookieOf(request),
      accessToken: this.bearerTokenOf(request),
    });

    this.clearRefreshTokenCookie(response);

    return {
      success: true,
    };
  }

  @UseGuards(JwtAuthGuard)
  @Get('me')
  me(@CurrentUser() user: RequestUser) {
    return {
      user,
    };
  }

  /** The cookie lives exactly as long as the refresh token inside it. */
  private setRefreshTokenCookie(
    response: Response,
    refreshToken: string,
    expiresAt: Date,
  ): void {
    response.cookie(this.getRefreshCookieName(), refreshToken, {
      ...this.getRefreshCookieOptions(),
      maxAge: Math.max(0, expiresAt.getTime() - Date.now()),
    });
  }

  private clearRefreshTokenCookie(response: Response): void {
    response.clearCookie(
      this.getRefreshCookieName(),
      this.getRefreshCookieOptions(),
    );
  }

  private getRefreshCookieName(): string {
    return this.configService.getOrThrow<string>('auth.refreshTokenCookieName');
  }

  private getRefreshCookieOptions(): CookieOptions {
    const nodeEnv = this.configService.getOrThrow<string>('app.nodeEnv');
    const isProduction = nodeEnv === 'production';

    return {
      httpOnly: true,
      secure: isProduction,
      sameSite: isProduction ? 'none' : 'lax',
      path: '/api/auth',
    };
  }

  private refreshCookieOf(request: Request): string | undefined {
    const cookies = request.cookies as Record<string, unknown> | undefined;
    const value = cookies?.[this.getRefreshCookieName()];

    return typeof value === 'string' && value !== '' ? value : undefined;
  }

  private bearerTokenOf(request: Request): string | undefined {
    const header = request.headers.authorization;

    return header?.startsWith('Bearer ') ? header.slice(7).trim() : undefined;
  }
}
