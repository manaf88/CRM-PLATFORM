import { IsEnum, IsUUID } from 'class-validator';

import { TaskAssigneeRole } from '../enums/task-assignee-role.enum';

export class TaskAssigneeInputDto {
  @IsUUID()
  userId!: string;

  @IsEnum(TaskAssigneeRole)
  role!: TaskAssigneeRole;
}
