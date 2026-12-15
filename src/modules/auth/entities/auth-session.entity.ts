import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';

import { User } from '../../users/entities/user.entity';

/**
 * One signed-in browser or device. Each has its own refresh token, so signing
 * in on a phone no longer ends the laptop's session, and one bad token ends
 * only the session it belongs to.
 *
 * Refresh tokens rotate on every use, and only the current one is accepted:
 * an earlier token coming back ends the session (reuse detection). Access
 * tokens carry the session id too, so an ended session stops them at once.
 */
@Entity('auth_sessions')
@Index('IDX_auth_sessions_user', ['userId'])
export class AuthSession {
  /** Also the `sid` claim inside the session's refresh tokens. */
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;

  /** SHA-256 of the current refresh token. Never the token itself. */
  @Column({ name: 'token_hash', type: 'varchar', length: 64 })
  tokenHash!: string;

  /** SHA-256 of the token the last rotation replaced. */
  @Column({
    name: 'previous_token_hash',
    type: 'varchar',
    length: 64,
    nullable: true,
  })
  previousTokenHash!: string | null;

  @Column({ name: 'rotated_at', type: 'timestamptz', nullable: true })
  rotatedAt!: Date | null;

  /**
   * No longer written (always null). It held the current token for a grace
   * window that let a replaced token be exchanged again; that window is gone.
   * Kept so the schema matches deployed databases without a migration.
   */
  @Column({ name: 'grace_token', type: 'text', nullable: true })
  graceToken!: string | null;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ name: 'last_used_at', type: 'timestamptz', nullable: true })
  lastUsedAt!: Date | null;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt!: Date | null;

  /** LOGOUT, REUSE_DETECTED. */
  @Column({
    name: 'revoked_reason',
    type: 'varchar',
    length: 40,
    nullable: true,
  })
  revokedReason!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
