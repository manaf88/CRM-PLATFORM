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
import { Report } from './report.entity';

/**
 * Every time a report is shown to the client or taken back (D-2): who, when,
 * and which way. Rows are only ever added.
 */
@Entity('report_visibility_events')
@Index('IDX_report_visibility_events_report', ['reportId'])
export class ReportVisibilityEvent {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'report_id', type: 'uuid' })
  reportId!: string;

  @ManyToOne(() => Report, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'report_id' })
  report!: Report;

  @Column({ name: 'company_id', type: 'uuid' })
  companyId!: string;

  /** true: shown to the client; false: taken back. */
  @Column({ type: 'boolean' })
  visible!: boolean;

  @Column({ name: 'actor_user_id', type: 'uuid', nullable: true })
  actorUserId!: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'actor_user_id' })
  actor!: User | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
