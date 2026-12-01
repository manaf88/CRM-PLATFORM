import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';

import { BudgetLine } from './budget-line.entity';
import { ExpenseCategory } from './expense-category.entity';

/**
 * Which budget line a category reports under, from a date on. Rows are only
 * ever added: changing the mapping adds a row with a later date, so a report
 * for an old month still uses the mapping that held then.
 */
@Entity('category_budget_line_mappings')
@Index(
  'UQ_category_budget_line_mappings_from',
  ['categoryId', 'effectiveFrom'],
  {
    unique: true,
  },
)
export class CategoryBudgetLineMapping {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'category_id', type: 'uuid' })
  categoryId!: string;

  @ManyToOne(() => ExpenseCategory, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'category_id' })
  category!: ExpenseCategory;

  @Column({ name: 'budget_line_id', type: 'uuid' })
  budgetLineId!: string;

  @ManyToOne(() => BudgetLine, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'budget_line_id' })
  budgetLine!: BudgetLine;

  /** YYYY-MM-DD, inclusive. */
  @Column({ name: 'effective_from', type: 'date' })
  effectiveFrom!: string;

  @Column({ name: 'created_by_id', type: 'uuid', nullable: true })
  createdById!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
