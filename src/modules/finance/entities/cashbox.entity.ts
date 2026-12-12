import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';

import { User } from '../../users/entities/user.entity';
import {
  CashboxOpeningStatus,
  CashboxStatus,
} from '../enums/finance-status.enum';
import { Currency } from './currency.entity';
import { FinancialUnit } from './financial-unit.entity';

/**
 * The cash one unit holds in one currency. There is no balance column on
 * purpose: the balance is the approved opening amount plus the cash
 * movements recorded since, and is never typed in.
 */
@Entity('cashboxes')
// Negative opening balances wait for an approved policy.
@Check('CHK_cashboxes_opening_not_negative', `"opening_amount" >= 0`)
@Index('IDX_cashboxes_unit', ['unitId'])
// One live cashbox per unit and currency — active, or proposed and waiting
// for approval (OD-11) — so approving a proposal can never produce a second
// active box. Inactive ones may pile up.
@Index('UQ_cashboxes_live_unit_currency', ['unitId', 'currencyCode'], {
  unique: true,
  where: `"status" <> 'INACTIVE'`,
})
export class Cashbox {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'unit_id', type: 'uuid' })
  unitId!: string;

  @ManyToOne(() => FinancialUnit, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'unit_id' })
  unit!: FinancialUnit;

  @Column({ name: 'currency_code', type: 'varchar', length: 10 })
  currencyCode!: string;

  @ManyToOne(() => Currency, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'currency_code' })
  currency!: Currency;

  @Column({ type: 'varchar', length: 120 })
  name!: string;

  @Column({ type: 'enum', enum: CashboxStatus, default: CashboxStatus.ACTIVE })
  status!: CashboxStatus;

  /** Decimal string, in the cashbox currency. */
  @Column({ name: 'opening_amount', type: 'numeric', precision: 20, scale: 6 })
  openingAmount!: string;

  /** The day the opening amount was counted (YYYY-MM-DD). */
  @Column({ name: 'opening_effective_date', type: 'date' })
  openingEffectiveDate!: string;

  /** Where the opening amount comes from: a count, a statement, a handover. */
  @Column({ name: 'opening_note', type: 'text', nullable: true })
  openingNote!: string | null;

  @Column({
    name: 'opening_status',
    type: 'enum',
    enum: CashboxOpeningStatus,
    default: CashboxOpeningStatus.PENDING_APPROVAL,
  })
  openingStatus!: CashboxOpeningStatus;

  /** Last person to set the opening amount — who may not approve it. */
  @Column({ name: 'opening_proposed_by_id', type: 'uuid', nullable: true })
  openingProposedById!: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'opening_proposed_by_id' })
  openingProposedBy!: User | null;

  @Column({ name: 'opening_approved_by_id', type: 'uuid', nullable: true })
  openingApprovedById!: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'opening_approved_by_id' })
  openingApprovedBy!: User | null;

  @Column({ name: 'opening_approved_at', type: 'timestamptz', nullable: true })
  openingApprovedAt!: Date | null;

  @Column({ name: 'created_by_id', type: 'uuid', nullable: true })
  createdById!: string | null;

  @VersionColumn()
  version!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
