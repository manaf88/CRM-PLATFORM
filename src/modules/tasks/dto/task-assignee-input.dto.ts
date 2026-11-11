import { IsEnum, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';

import { TaskAssigneeRole } from '../enums/task-assignee-role.enum';

/**
 * One person on the flow.
 *
 * Without `stepOrder` on anybody, every person is a step of their own, run in
 * the order sent. With it — on everybody — people sharing a number work on
 * that step side by side, and the steps run in ascending order (numbers are
 * closed up: 1, 3, 7 become steps 1, 2, 3).
 */
export class TaskAssigneeInputDto {
  @IsUUID()
  userId!: string;

  @IsEnum(TaskAssigneeRole)
  role!: TaskAssigneeRole;

  /** Which step this person works on. People sharing it work in parallel. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  stepOrder?: number;

  /**
   * Who approves this step before the flow moves on. Left out, the step is
   * finished as soon as everybody on it has submitted. On a step with several
   * people it may be given on one of them or on all — but it must be the
   * same person.
   */
  @IsOptional()
  @IsUUID()
  approverId?: string;
}
