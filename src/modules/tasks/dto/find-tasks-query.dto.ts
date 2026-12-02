import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import { TaskPriority } from '../enums/task-priority.enum';
import { TaskRelatedEntityType } from '../enums/task-related-entity-type.enum';
import { TaskStatus } from '../enums/task-status.enum';
import { TaskType } from '../enums/task-type.enum';

export class FindTasksQueryDto {
  @IsOptional()
  @IsEnum(TaskStatus)
  status?: TaskStatus;

  @IsOptional()
  @IsEnum(TaskPriority)
  priority?: TaskPriority;

  /** Tasks that have this type among theirs. */
  @IsOptional()
  @IsEnum(TaskType)
  taskType?: TaskType;

  /**
   * The caller's own drafts instead of issued tasks. Nobody else's drafts are
   * ever returned.
   */
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  drafts?: boolean;

  @IsOptional()
  @IsUUID()
  assignedToId?: string;

  /**
   * Reviews held by this person: tasks they approve, directly or as the
   * approver of a live step.
   */
  @IsOptional()
  @IsUUID()
  approverId?: string;

  @IsOptional()
  @IsEnum(TaskRelatedEntityType)
  relatedEntityType?: TaskRelatedEntityType;

  @IsOptional()
  @IsUUID()
  relatedEntityId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}
