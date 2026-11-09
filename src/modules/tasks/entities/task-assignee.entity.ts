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
 * One step in a task's flow: one person, in one role, in a fixed place in the
 * order — with their own status, their own clock, and optionally their own
 * approver. Step 2 is not even announced until step 1 is done.
 *
 * The same person may hold two steps in two roles; the same person in the
 * same role only once.
 */
@Entity('task_assignees')
@Index(['taskId'])
@Index(['taskId', 'stepOrder'], { unique: true })
@Index(['companyId', 'userId'])
@Index(['taskId', 'userId', 'role'], { unique: true })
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

  /** 1-based position in the flow. */
  @Column({ name: 'step_order', type: 'int' })
  stepOrder!: number;

  @Column({
    type: 'enum',
    enum: TaskStepStatus,
    default: TaskStepStatus.PENDING,
  })
  status!: TaskStepStatus;

  /** Who signs this step off before the next one starts. Null: nobody. */
  @Column({ name: 'approver_id', type: 'uuid', nullable: true })
  approverId!: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'approver_id' })
  approver!: User | null;

  /** When it became this person's turn. */
  @Column({ name: 'reached_at', type: 'timestamptz', nullable: true })
  reachedAt!: Date | null;

  /** When this person started — their clock, nobody else's. */
  @Column({ name: 'started_at', type: 'timestamptz', nullable: true })
  startedAt!: Date | null;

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
