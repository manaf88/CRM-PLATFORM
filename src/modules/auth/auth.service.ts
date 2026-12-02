import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';

import * as argon2 from 'argon2';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from 'crypto';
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
};

type TokenUser = {
  id: string;
  email: string;
  fullName: string;
  platformRole: PlatformRole;
};

/**
 * How long after a rotation the replaced refresh token is still accepted —
 * long enough for two tabs that refreshed at the same moment, far too short
 * to be useful to somebody who stole an old token.
 */
const ROTATION_GRACE_MS = 30_000;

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

  /** Ends this device's session only; the person stays signed in elsewhere. */
  async logout(userId: string, refreshToken?: string): Promise<void> {
    const sid = refreshToken ? this.sessionIdOf(refreshToken) : null;

    if (sid) {
      await this.sessionsRepository.update(
        { id: sid, userId, revokedAt: IsNull() },
        { revokedAt: new Date(), revokedReason: 'LOGOUT', graceToken: null },
      );
    }

    // Clears the pre-session token too, if this device still had one.
    await this.usersService.clearRefreshTokenHash(userId);
  }

  // --------------------------------------------------------------- sessions

  private async openSession(user: TokenUser): Promise<AuthResult> {
    const sessionId = randomUUID();
    const tokens = await this.generateTokens(user, sessionId);

    await this.sessionsRepository.insert({
      id: sessionId,
      userId: user.id,
      tokenHash: sha256(tokens.refreshToken),
      expiresAt: this.expiryOf(tokens.refreshToken),
      lastUsedAt: new Date(),
    });

    return { user: this.toAuthUser(user), ...tokens };
  }

  /**
   * The current token rotates. The token it replaced is accepted for the
   * grace window and answered with the same new token, so racing tabs end up
   * holding one valid token. Any other old token means it was copied: the
   * session ends.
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
        session.graceToken = this.seal(tokens.refreshToken);
        session.expiresAt = this.expiryOf(tokens.refreshToken);
        session.lastUsedAt = now;
        await repository.save(session);

        return { kind: 'issued' as const, tokens };
      }

      const inGrace =
        session.previousTokenHash === presented &&
        session.rotatedAt !== null &&
        now.getTime() - session.rotatedAt.getTime() <= ROTATION_GRACE_MS &&
        session.graceToken !== null;

      if (inGrace) {
        const current = this.open(session.graceToken as string);

        if (current) {
          return {
            kind: 'issued' as const,
            tokens: {
              accessToken: await this.signAccessToken(user),
              refreshToken: current,
            },
          };
        }
      }

      // An old token came back after it was replaced: it was copied.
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
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const refreshExpiresIn = this.configService.getOrThrow<string>(
      'auth.jwtRefreshExpiresIn',
    ) as SignOptions['expiresIn'];

    const [accessToken, refreshToken] = await Promise.all([
      this.signAccessToken(user),
      this.jwtService.signAsync(
        { ...this.claimsOf(user), sid: sessionId, jti: randomUUID() },
        { secret: this.refreshSecret(), expiresIn: refreshExpiresIn },
      ),
    ]);

    return { accessToken, refreshToken };
  }

  private signAccessToken(user: TokenUser): Promise<string> {
    const accessExpiresIn = this.configService.getOrThrow<string>(
      'auth.jwtAccessExpiresIn',
    ) as SignOptions['expiresIn'];

    return this.jwtService.signAsync(this.claimsOf(user), {
      secret: this.configService.getOrThrow<string>('auth.jwtAccessSecret'),
      expiresIn: accessExpiresIn,
    });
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

  /** The session id inside a refresh token, if it is ours and well formed. */
  private sessionIdOf(token: string): string | null {
    try {
      const payload = this.jwtService.verify<JwtPayload>(token, {
        secret: this.refreshSecret(),
      });

      return payload.sid ?? null;
    } catch {
      return null;
    }
  }

  private refreshSecret(): string {
    return this.configService.getOrThrow<string>('auth.jwtRefreshSecret');
  }

  // ------------------------------------------------- grace token encryption

  private graceKey(): Buffer {
    return createHash('sha256')
      .update(`${this.refreshSecret()}:session-grace`)
      .digest();
  }

  private seal(token: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.graceKey(), iv);
    const body = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);

    return [iv, cipher.getAuthTag(), body]
      .map((part) => part.toString('base64'))
      .join('.');
  }

  private open(sealed: string): string | null {
    try {
      const [iv, tag, body] = sealed
        .split('.')
        .map((part) => Buffer.from(part, 'base64'));
      const decipher = createDecipheriv('aes-256-gcm', this.graceKey(), iv);
      decipher.setAuthTag(tag);

      return Buffer.concat([decipher.update(body), decipher.final()]).toString(
        'utf8',
      );
    } catch {
      return null;
    }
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
