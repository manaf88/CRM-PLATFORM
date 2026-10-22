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
import { Task } from './task.entity';

/**
 * One person on a task, in one role. The same person may appear twice in two
 * roles; the same person in the same role only once.
 */
@Entity('task_assignees')
@Index(['taskId'])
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
    enumName: 'task_assignees_role_enum',
  })
  role!: TaskAssigneeRole;

  @Column({ name: 'assigned_by_id', type: 'uuid', nullable: true })
  assignedById!: string | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;
}
