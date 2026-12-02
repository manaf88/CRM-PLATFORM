import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, Repository } from 'typeorm';

import { AuthSession } from './entities/auth-session.entity';

/** Expired and long-revoked sessions are of no use to anybody. */
@Injectable()
export class AuthSessionCleanupService {
  constructor(
    @InjectRepository(AuthSession)
    private readonly sessionsRepository: Repository<AuthSession>,
  ) {}

  @Cron('20 4 * * *', { name: 'auth-session-cleanup' })
  async removeDeadSessions(): Promise<void> {
    const monthAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    await this.sessionsRepository.delete({ expiresAt: LessThan(new Date()) });
    await this.sessionsRepository.delete({ revokedAt: LessThan(monthAgo) });
  }
}
