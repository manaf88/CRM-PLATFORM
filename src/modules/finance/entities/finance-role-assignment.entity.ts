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
import { FinanceRole } from '../enums/finance-role.enum';
import { FinancialUnit } from './financial-unit.entity';

/**
 * Somebody holds a finance role, for one unit or (unit null) for all of them.
 * Revoking keeps the row, so who could do what at any past date is known.
 */
@Entity('finance_role_assignments')
@Index('IDX_finance_role_assignments_user', ['userId'])
// scope_key instead of unit_id: Postgres treats two NULL unit ids as
// different, which would let the same all-units role be granted twice.
@Index('UQ_finance_role_assignments_active', ['userId', 'role', 'scopeKey'], {
  unique: true,
  where: `"revoked_at" IS NULL`,
})
export class FinanceRoleAssignment {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;

  @Column({ type: 'enum', enum: FinanceRole })
  role!: FinanceRole;

  /** Null: every unit. */
  @Column({ name: 'unit_id', type: 'uuid', nullable: true })
  unitId!: string | null;

  @ManyToOne(() => FinancialUnit, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'unit_id' })
  unit!: FinancialUnit | null;

  /** The unit id, or ALL. Kept by the service; only there for uniqueness. */
  @Column({ name: 'scope_key', type: 'varchar', length: 64 })
  scopeKey!: string;

  @Column({ name: 'granted_by_id', type: 'uuid', nullable: true })
  grantedById!: string | null;

  @CreateDateColumn({ name: 'granted_at', type: 'timestamptz' })
  grantedAt!: Date;

  /** Why it was granted (OD-14). Null on assignments from before OD-14. */
  @Column({ name: 'grant_reason', type: 'text', nullable: true })
  grantReason!: string | null;

  @Column({ name: 'revoked_by_id', type: 'uuid', nullable: true })
  revokedById!: string | null;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt!: Date | null;

  /** Why it was revoked (OD-14, CQ-42). Also in the audit entry. */
  @Column({ name: 'revoke_reason', type: 'text', nullable: true })
  revokeReason!: string | null;
}
