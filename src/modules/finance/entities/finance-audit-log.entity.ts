import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

/**
 * Every sensitive finance action, written in the same transaction as the
 * change itself. Append-only: a database trigger refuses UPDATE, DELETE and
 * TRUNCATE on this table, so not even the API can rewrite it.
 */
@Entity('finance_audit_logs')
@Index('IDX_finance_audit_logs_entity', ['entityType', 'entityId'])
@Index('IDX_finance_audit_logs_actor', ['actorUserId'])
@Index('IDX_finance_audit_logs_occurred', ['occurredAt'])
export class FinanceAuditLog {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @CreateDateColumn({ name: 'occurred_at', type: 'timestamptz' })
  occurredAt!: Date;

  /** Null only for actions the platform takes by itself. */
  @Column({ name: 'actor_user_id', type: 'uuid', nullable: true })
  actorUserId!: string | null;

  /** e.g. CASHBOX_CREATED, CASHBOX_OPENING_APPROVED, ROLE_GRANTED. */
  @Column({ type: 'varchar', length: 80 })
  action!: string;

  @Column({ name: 'entity_type', type: 'varchar', length: 60 })
  entityType!: string;

  @Column({ name: 'entity_id', type: 'varchar', length: 64 })
  entityId!: string;

  @Column({ name: 'unit_id', type: 'uuid', nullable: true })
  unitId!: string | null;

  /** Ties every entry of one request together, and to the error a user saw. */
  @Column({ name: 'correlation_id', type: 'varchar', length: 64 })
  correlationId!: string;

  /** api, import, system. */
  @Column({ type: 'varchar', length: 20, default: 'api' })
  source!: string;

  @Column({ type: 'text', nullable: true })
  reason!: string | null;

  /** Only the fields that matter, never secrets. */
  @Column({ type: 'jsonb', nullable: true })
  before!: Record<string, unknown> | null;

  @Column({ type: 'jsonb', nullable: true })
  after!: Record<string, unknown> | null;

  /** Payroll-related: only readers with VIEW_PAYROLL_SENSITIVE see it. */
  @Column({ type: 'boolean', default: false })
  sensitive!: boolean;
}
