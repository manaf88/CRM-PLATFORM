import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { InjectRepository } from '@nestjs/typeorm';

import { ExtractJwt, Strategy } from 'passport-jwt';
import { Repository } from 'typeorm';

import { UsersService } from '../../users/users.service';
import { AuthSession } from '../entities/auth-session.entity';
import { JwtPayload } from '../types/jwt-payload.type';
import { RequestUser } from '../types/request-user.type';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    private readonly usersService: UsersService,
    @InjectRepository(AuthSession)
    private readonly sessionsRepository: Repository<AuthSession>,
    configService: ConfigService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: configService.getOrThrow<string>('auth.jwtAccessSecret'),
    });
  }

  async validate(payload: JwtPayload): Promise<RequestUser> {
    const user = await this.usersService.findActiveById(payload.sub);

    if (!user) {
      throw new UnauthorizedException('Invalid or expired token');
    }

    // The token's session must still be live: signed out, ended by refresh
    // token reuse, expired, or started before a password or role change all
    // stop the access token at once. Tokens issued before access tokens named
    // their session carry no `sid` and simply run out (JWT_ACCESS_EXPIRES_IN).
    if (payload.sid && !(await this.sessionIsLive(payload.sid, user.id))) {
      throw new UnauthorizedException('Invalid or expired token');
    }

    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      platformRole: user.platformRole,
    };
  }

  private sessionIsLive(sessionId: string, userId: string): Promise<boolean> {
    return this.sessionsRepository
      .createQueryBuilder('session')
      .innerJoin('session.user', 'user')
      .where('session.id = :sessionId', { sessionId })
      .andWhere('session.userId = :userId', { userId })
      .andWhere('session.revokedAt IS NULL')
      .andWhere('session.expiresAt > now()')
      .andWhere(
        '(user.sessionsValidFrom IS NULL OR session.createdAt >= user.sessionsValidFrom)',
      )
      .getExists();
  }
}
