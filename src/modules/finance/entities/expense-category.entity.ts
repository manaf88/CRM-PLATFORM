import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';

/**
 * What an expense was for — Office Expenses, Transportation… Kept forever:
 * a category is switched off, never deleted, so old expenses keep their label.
 */
@Entity('expense_categories')
@Index('UQ_expense_categories_code', ['code'], { unique: true })
export class ExpenseCategory {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** Stable code, e.g. OFFICE_EXPENSES. Never changes once created. */
  @Column({ type: 'varchar', length: 60 })
  code!: string;

  @Column({ type: 'varchar', length: 120 })
  label!: string;

  /**
   * Other spellings found in the old Excel files, so imported rows can be
   * matched to the right category.
   */
  @Column({ type: 'text', array: true, default: [] })
  aliases!: string[];

  @Column({ type: 'boolean', default: true })
  active!: boolean;

  @VersionColumn()
  version!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
