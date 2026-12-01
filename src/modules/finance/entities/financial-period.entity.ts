import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';

import { FinancialPeriodStatus } from '../enums/finance-status.enum';

/** One calendar month of the books, agency-wide. */
@Entity('financial_periods')
@Check('CHK_financial_periods_month', `"month" BETWEEN 1 AND 12`)
@Check('CHK_financial_periods_dates', `"start_date" <= "end_date"`)
@Index('UQ_financial_periods_month', ['year', 'month'], { unique: true })
export class FinancialPeriod {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'smallint' })
  year!: number;

  /** 1–12. */
  @Column({ type: 'smallint' })
  month!: number;

  /** First day of the month, YYYY-MM-DD. */
  @Column({ name: 'start_date', type: 'date' })
  startDate!: string;

  /** Last day of the month, YYYY-MM-DD, inclusive. */
  @Column({ name: 'end_date', type: 'date' })
  endDate!: string;

  /** The business timezone the month's days are counted in. */
  @Column({ type: 'varchar', length: 64 })
  timezone!: string;

  @Column({
    type: 'enum',
    enum: FinancialPeriodStatus,
    default: FinancialPeriodStatus.OPEN,
  })
  status!: FinancialPeriodStatus;

  @Column({ name: 'created_by_id', type: 'uuid', nullable: true })
  createdById!: string | null;

  @VersionColumn()
  version!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
