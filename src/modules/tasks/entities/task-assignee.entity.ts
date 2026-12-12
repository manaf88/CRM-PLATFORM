import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';

import { Company } from '../../companies/entities/company.entity';
import { User } from '../../users/entities/user.entity';
import { TaskAssigneeRole } from '../enums/task-assignee-role.enum';
import { TaskStepStatus } from '../enums/task-step-status.enum';
import { Task } from './task.entity';

/**
 * One person's part in a task's flow: one person, in one role, on one step —
 * with their own status and their own clock. Several people may share a step
 * and work on it side by side; the step's approver is the same on all of
 * them. Step 2 is not even announced until step 1 is done.
 *
 * The same person may be on two steps in two roles; the same person in the
 * same role only once, and never twice on the same step.
 */
@Entity('task_assignees')
@Index(['taskId'])
@Index(['companyId', 'userId'])
@Index(['taskId', 'userId', 'role'], { unique: true })
// Employee workload: a person's rows, and the steps waiting on an approver.
@Index('IDX_task_assignees_user_status', ['userId', 'status'])
@Index('IDX_task_assignees_approver_status', ['approverId', 'status'])
export class TaskAssignee {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'company_id', type: 'uuid' })
  companyId!: string;

  @ManyToOne(() => Company, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'company_id' })
  company!: Company;

  @Column({ name: 'task_id', type: 'uuid' })
  taskId!: string;

  @ManyToOne(() => Task, (task) => task.assignees, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'task_id' })
  task!: Task;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;

  @Column({
    type: 'enum',
    enum: TaskAssigneeRole,
  })
  role!: TaskAssigneeRole;

  /** 1-based position in the flow. Shared by everybody on the same step. */
  @Column({ name: 'step_order', type: 'int' })
  stepOrder!: number;

  @Column({
    type: 'enum',
    enum: TaskStepStatus,
    default: TaskStepStatus.PENDING,
  })
  status!: TaskStepStatus;

  /**
   * Who signs this step off before the next one starts. The same on every
   * person of the step. Null: nobody.
   */
  @Column({ name: 'approver_id', type: 'uuid', nullable: true })
  approverId!: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'approver_id' })
  approver!: User | null;

  /** When it became this person's turn — or when they joined a live step. */
  @Column({ name: 'reached_at', type: 'timestamptz', nullable: true })
  reachedAt!: Date | null;

  /** When this person started — their clock, nobody else's. */
  @Column({ name: 'started_at', type: 'timestamptz', nullable: true })
  startedAt!: Date | null;

  /** When this person handed their part in. */
  @Column({ name: 'submitted_at', type: 'timestamptz', nullable: true })
  submittedAt!: Date | null;

  @Column({ name: 'reviewed_at', type: 'timestamptz', nullable: true })
  reviewedAt!: Date | null;

  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt!: Date | null;

  /** The step approver's last note when sending it back. */
  @Column({ name: 'review_note', type: 'text', nullable: true })
  reviewNote!: string | null;

  @Column({ name: 'assigned_by_id', type: 'uuid', nullable: true })
  assignedById!: string | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;
}
