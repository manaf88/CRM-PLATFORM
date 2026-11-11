import {
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

import { TaskStatus } from '../enums/task-status.enum';

export class UpdateTaskStatusDto {
  @IsEnum(TaskStatus)
  status!: TaskStatus;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;

  /**
   * Admins only, on a step with several people: whose part to start. Left
   * out, it is the caller's own part.
   */
  @IsOptional()
  @IsUUID()
  onBehalfOfUserId?: string;
}
