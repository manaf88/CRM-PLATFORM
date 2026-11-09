import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

import { Company } from '../../companies/entities/company.entity';
import { User } from '../../users/entities/user.entity';
import { TaskPriority } from '../enums/task-priority.enum';
import { TaskRelatedEntityType } from '../enums/task-related-entity-type.enum';
import { TaskStatus } from '../enums/task-status.enum';
import { LegacyTaskType } from '../enums/legacy-task-type.enum';
import { TaskType } from '../enums/task-type.enum';
import { TaskAssignee } from './task-assignee.entity';
import { Campaign } from 'src/modules/campaigns/entities/campaign.entity';
@Entity('tasks')
@Index(['companyId'])
@Index(['companyId', 'status'])
@Index(['companyId', 'isDraft'])
@Index(['companyId', 'priority'])
@Index(['assignedToId'])
@Index(['approverId'])
@Index(['companyId', 'status', 'approverId'])
@Index(['dueDate'])
@Index(['relatedEntityType', 'relatedEntityId'])
@Index(['relatedEntityId', 'sequence'])
@Index(['companyId', 'campaignId'])
export class Task {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'company_id', type: 'uuid' })
  companyId!: string;

  @ManyToOne(() => Company, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'company_id' })
  company!: Company;

  @Column({ type: 'varchar', length: 180 })
  title!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  /**
   * The single type from before types became a multi-select. Not read or
   * returned any more; kept mapped so the column and its data survive until a
   * later migration drops it.
   */
  @Column({
    name: 'task_type',
    type: 'enum',
    enum: LegacyTaskType,
    nullable: true,
    select: false,
  })
  legacyTaskType!: LegacyTaskType | null;

  /** One or more kinds of work. Empty means nobody has said yet. */
  @Column({
    name: 'task_types',
    type: 'enum',
    enum: TaskType,
    array: true,
    // An array literal, not a function: TypeORM renders a function default
    // on an enum array as the function's source text, which breaks
    // synchronize in development.
    default: [],
  })
  taskTypes!: TaskType[];

  /** The wording for OTHER. Null whenever OTHER is not one of the types. */
  @Column({
    name: 'custom_task_type',
    type: 'varchar',
    length: 120,
    nullable: true,
  })
  customTaskType!: string | null;

  /**
   * Saved but not yet issued. A draft is visible to the person who wrote it
   * and nobody else: no notifications, no queues, no dashboards.
   */
  @Column({ name: 'is_draft', type: 'boolean', default: false })
  isDraft!: boolean;

  @Column({
    type: 'enum',
    enum: TaskStatus,
    default: TaskStatus.TODO,
  })
  status!: TaskStatus;

  @Column({
    type: 'enum',
    enum: TaskPriority,
    default: TaskPriority.MEDIUM,
  })
  priority!: TaskPriority;

  @Column({ name: 'assigned_to_id', type: 'uuid', nullable: true })
  assignedToId!: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'assigned_to_id' })
  assignedTo!: User | null;

  /**
   * Everybody on the task and the part each plays. `assignedToId` above is
   * the lead doer — the one who submits for review — and is kept as the
   * first of these when the list is what the caller sent.
   */
  @OneToMany(() => TaskAssignee, (assignee) => assignee.task)
  assignees!: TaskAssignee[];

  /**
   * Who says yes before this task is finished. Resolved from the
   * responsibility matrix at creation when the caller does not name one, and
   * then left alone: changing the matrix later never rewrites existing tasks.
   */
  @Column({ name: 'approver_id', type: 'uuid', nullable: true })
  approverId!: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'approver_id' })
  approver!: User | null;

  /**
   * When the doer handed it over. This is the clock the dashboard ages, so it
   * is cleared the moment the task comes back to the doer.
   */
  @Column({
    name: 'submitted_for_review_at',
    type: 'timestamptz',
    nullable: true,
  })
  submittedForReviewAt!: Date | null;

  @Column({ name: 'reviewed_at', type: 'timestamptz', nullable: true })
  reviewedAt!: Date | null;

  /** The approver's last note. Every note is kept in the activity log. */
  @Column({ name: 'review_note', type: 'text', nullable: true })
  reviewNote!: string | null;

  @Column({
    name: 'related_entity_type',
    type: 'enum',
    enum: TaskRelatedEntityType,
    nullable: true,
  })
  relatedEntityType!: TaskRelatedEntityType | null;

  @Column({ name: 'related_entity_id', type: 'uuid', nullable: true })
  relatedEntityId!: string | null;

  /**
   * Where this task sits in its post's internal chain — copy is 1, design is
   * 2. Null means the task is not part of a chain and answers to nobody.
   *
   * The order is a gate on *submitting for review*, not on starting work:
   * people prepare the design while the copy is still being written, they
   * just cannot hand it over before the copy has been approved.
   */
  @Column({ type: 'int', nullable: true })
  sequence!: number | null;

  @Column({ name: 'due_date', type: 'timestamptz', nullable: true })
  dueDate!: Date | null;

  @Column({ name: 'campaign_id', type: 'uuid', nullable: true })
  campaignId!: string | null;

  @ManyToOne(() => Campaign, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'campaign_id' })
  campaign!: Campaign | null;

  /**
   * The first time anybody moved the task to IN_PROGRESS. Set once and never
   * cleared, so a task that bounces back to TODO does not "start" twice — and
   * the supervisor is not told twice.
   */
  @Column({ name: 'started_at', type: 'timestamptz', nullable: true })
  startedAt!: Date | null;

  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt!: Date | null;

  @Column({ type: 'text', nullable: true })
  notes!: string | null;

  @Column({ name: 'created_by_id', type: 'uuid', nullable: true })
  createdById!: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'created_by_id' })
  createdBy!: User | null;

  @Column({ name: 'updated_by_id', type: 'uuid', nullable: true })
  updatedById!: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'updated_by_id' })
  updatedBy!: User | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}
