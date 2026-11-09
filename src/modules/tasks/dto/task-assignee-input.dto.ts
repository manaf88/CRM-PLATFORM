import { IsEnum, IsOptional, IsUUID } from 'class-validator';

import { TaskAssigneeRole } from '../enums/task-assignee-role.enum';

/** One step of the flow. Steps run in the order they are sent. */
export class TaskAssigneeInputDto {
  @IsUUID()
  userId!: string;

  @IsEnum(TaskAssigneeRole)
  role!: TaskAssigneeRole;

  /**
   * Who approves this step before the flow moves on. Left out, the step is
   * finished as soon as its person submits it.
   */
  @IsOptional()
  @IsUUID()
  approverId?: string;
}
