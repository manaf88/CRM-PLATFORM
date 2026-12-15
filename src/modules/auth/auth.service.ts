import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';

import * as argon2 from 'argon2';
import { createHash, randomUUID } from 'crypto';
import type { SignOptions } from 'jsonwebtoken';
import { DataSource, IsNull, Repository } from 'typeorm';

import { PlatformRole } from '../users/enums/platform-role.enum';
import { UserStatus } from '../users/enums/user-status.enum';
import { UsersService } from '../users/users.service';
import { LoginDto } from './dto/login.dto';
import { AuthSession } from './entities/auth-session.entity';
import { JwtPayload } from './types/jwt-payload.type';

type AuthUserResponse = {
  id: string;
  email: string;
  fullName: string;
  platformRole: PlatformRole;
};

type AuthResult = {
  user: AuthUserResponse;
  accessToken: string;
  refreshToken: string;
  /** When the refresh token expires; the cookie must not outlive it. */
  refreshTokenExpiresAt: Date;
};

type IssuedTokens = Omit<AuthResult, 'user'>;

type TokenUser = {
  id: string;
  email: string;
  fullName: string;
  platformRole: PlatformRole;
};

const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');

/**
 * Sign-in only. Accounts are created by a platform administrator
 * (`POST /users`) or by accepting an invitation — never by self sign-up.
 *
 * Every sign-in opens its own session (see AuthSession): a second device no
 * longer signs the first one out.
 */
@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    @InjectRepository(AuthSession)
    private readonly sessionsRepository: Repository<AuthSession>,
    private readonly dataSource: DataSource,
  ) {}

  async login(dto: LoginDto): Promise<AuthResult> {
    const user = await this.usersService.findByEmailWithPassword(dto.email);

    if (!user) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const isPasswordValid = await argon2.verify(
      user.passwordHash,
      dto.password,
    );

    if (!isPasswordValid) {
      throw new UnauthorizedException('Invalid credentials');
    }

    // Checked only after the password, so the answer reveals nothing to
    // somebody who does not already know it. A disabled account gets no
    // tokens at all — every guarded route already refuses it, but handing it
    // a token let the frontend believe the sign-in had worked.
    if (user.status !== UserStatus.ACTIVE) {
      throw new UnauthorizedException({
        statusCode: 401,
        error: 'Unauthorized',
        code: 'ACCOUNT_DISABLED',
        message: 'This account has been disabled. Ask an administrator.',
      });
    }

    return this.openSession(user);
  }

  async refresh(refreshToken: string): Promise<AuthResult> {
    let payload: JwtPayload;

    try {
      payload = await this.jwtService.verifyAsync<JwtPayload>(refreshToken, {
        secret: this.refreshSecret(),
      });
    } catch {
      throw new UnauthorizedException('Invalid refresh token');
    }

    const user = await this.usersService.findActiveByIdWithRefreshTokenHash(
      payload.sub,
    );

    if (!user) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    // A token issued before sessions existed: honour it once, through the old
    // single-hash check, and move it onto a session of its own. Nobody is
    // signed out by the deploy.
    if (!payload.sid) {
      return this.refreshLegacy(refreshToken, user);
    }

    return this.rotate(payload.sid, refreshToken, user);
  }

  /**
   * Ends this device's session only; the person stays signed in elsewhere.
   *
   * Needs no valid access token: the refresh cookie alone identifies the
   * session, so a browser whose access token already expired can still sign
   * out. An access token, if sent, identifies its session too. Unknown,
   * forged or already-ended tokens change nothing, and the answer is the same
   * either way.
   */
  async logout(tokens: {
    refreshToken?: string;
    accessToken?: string;
  }): Promise<void> {
    const refresh = tokens.refreshToken
      ? this.verifyQuietly(tokens.refreshToken, this.refreshSecret())
      : null;
    const access = tokens.accessToken
      ? this.verifyQuietly(tokens.accessToken, this.accessSecret())
      : null;

    for (const payload of [refresh, access]) {
      if (payload?.sid) {
        await this.sessionsRepository.update(
          { id: payload.sid, userId: payload.sub, revokedAt: IsNull() },
          { revokedAt: new Date(), revokedReason: 'LOGOUT', graceToken: null },
        );
      }
    }

    // A refresh token from before sessions existed lives on the user row.
    if (refresh && !refresh.sid) {
      await this.usersService.clearRefreshTokenHash(refresh.sub);
    }
  }

  // --------------------------------------------------------------- sessions

  private async openSession(user: TokenUser): Promise<AuthResult> {
    const sessionId = randomUUID();
    const tokens = await this.generateTokens(user, sessionId);

    await this.sessionsRepository.insert({
      id: sessionId,
      userId: user.id,
      tokenHash: sha256(tokens.refreshToken),
      expiresAt: tokens.refreshTokenExpiresAt,
      lastUsedAt: new Date(),
    });

    return { user: this.toAuthUser(user), ...tokens };
  }

  /**
   * Only the session's current token is accepted, and using it replaces it.
   * Any earlier token of the session coming back — however soon after the
   * rotation — means it was copied, so the whole session ends: the copy and
   * the token it was exchanged for both stop working (refresh token reuse
   * detection, RFC 9700 §4.14.2). Nothing is ever issued for an old token.
   *
   * Two tabs refreshing with the same cookie at the same moment therefore end
   * their session; the frontend must refresh one request at a time per
   * browser.
   */
  private async rotate(
    sessionId: string,
    refreshToken: string,
    user: TokenUser & { sessionsValidFrom?: Date | null },
  ): Promise<AuthResult> {
    const presented = sha256(refreshToken);

    const outcome = await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(AuthSession);
      const session = await repository.findOne({
        where: { id: sessionId, userId: user.id },
        lock: { mode: 'pessimistic_write' },
      });

      const now = new Date();

      if (
        !session ||
        session.revokedAt ||
        session.expiresAt <= now ||
        (user.sessionsValidFrom && session.createdAt < user.sessionsValidFrom)
      ) {
        return { kind: 'refused' as const };
      }

      if (session.tokenHash === presented) {
        const tokens = await this.generateTokens(user, session.id);

        session.previousTokenHash = session.tokenHash;
        session.tokenHash = sha256(tokens.refreshToken);
        session.rotatedAt = now;
        session.graceToken = null;
        session.expiresAt = tokens.refreshTokenExpiresAt;
        session.lastUsedAt = now;
        await repository.save(session);

        return { kind: 'issued' as const, tokens };
      }

      // A genuine token of this session that is no longer its current one.
      session.revokedAt = now;
      session.revokedReason = 'REUSE_DETECTED';
      session.graceToken = null;
      await repository.save(session);

      return { kind: 'reused' as const };
    });

    if (outcome.kind === 'reused') {
      this.logger.warn(
        `Refresh token reuse on session ${sessionId} of user ${user.id}: session ended`,
      );
    }

    if (outcome.kind !== 'issued') {
      throw new UnauthorizedException('Invalid refresh token');
    }

    return { user: this.toAuthUser(user), ...outcome.tokens };
  }

  private async refreshLegacy(
    refreshToken: string,
    user: TokenUser & { refreshTokenHash?: string | null },
  ): Promise<AuthResult> {
    if (
      !user.refreshTokenHash ||
      !(await argon2.verify(user.refreshTokenHash, refreshToken))
    ) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    await this.usersService.clearRefreshTokenHash(user.id);

    return this.openSession(user);
  }

  // ----------------------------------------------------------------- tokens

  private async generateTokens(
    user: TokenUser,
    sessionId: string,
  ): Promise<IssuedTokens> {
    const refreshExpiresIn = this.configService.getOrThrow<string>(
      'auth.jwtRefreshExpiresIn',
    ) as SignOptions['expiresIn'];

    const [accessToken, refreshToken] = await Promise.all([
      this.signAccessToken(user, sessionId),
      this.jwtService.signAsync(
        { ...this.claimsOf(user), sid: sessionId, jti: randomUUID() },
        { secret: this.refreshSecret(), expiresIn: refreshExpiresIn },
      ),
    ]);

    return {
      accessToken,
      refreshToken,
      refreshTokenExpiresAt: this.expiryOf(refreshToken),
    };
  }

  /**
   * The access token names its session, so signing out (or the session
   * ending any other way) stops it at once instead of when it expires.
   */
  private signAccessToken(user: TokenUser, sessionId: string): Promise<string> {
    const accessExpiresIn = this.configService.getOrThrow<string>(
      'auth.jwtAccessExpiresIn',
    ) as SignOptions['expiresIn'];

    return this.jwtService.signAsync(
      { ...this.claimsOf(user), sid: sessionId },
      { secret: this.accessSecret(), expiresIn: accessExpiresIn },
    );
  }

  private claimsOf(user: TokenUser): JwtPayload {
    return {
      sub: user.id,
      email: user.email,
      platformRole: user.platformRole,
    };
  }

  private expiryOf(token: string): Date {
    const decoded = this.jwtService.decode<{ exp?: number }>(token);

    return new Date((decoded?.exp ?? 0) * 1000);
  }

  /** The claims of a token signed with `secret`, or null if it is not one. */
  private verifyQuietly(token: string, secret: string): JwtPayload | null {
    try {
      return this.jwtService.verify<JwtPayload>(token, { secret });
    } catch {
      return null;
    }
  }

  private refreshSecret(): string {
    return this.configService.getOrThrow<string>('auth.jwtRefreshSecret');
  }

  private accessSecret(): string {
    return this.configService.getOrThrow<string>('auth.jwtAccessSecret');
  }

  private toAuthUser(user: TokenUser): AuthUserResponse {
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      platformRole: user.platformRole,
    };
  }
}
