import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import {
  AttachmentLinkInputDto,
  AttachmentTextInputDto,
} from '../../attachments/dto/attachment-inputs.dto';
import { TaskPriority } from '../enums/task-priority.enum';
import { TaskAssigneeInputDto } from './task-assignee-input.dto';
import { TaskRelatedEntityType } from '../enums/task-related-entity-type.enum';
import { TaskType } from '../enums/task-type.enum';

export class CreateTaskDto {
  @IsString()
  @MinLength(2)
  @MaxLength(180)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(3000)
  description?: string;

  /** One or more kinds of work. Choosing OTHER requires `customTaskType`. */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsEnum(TaskType, { each: true })
  taskTypes?: TaskType[];

  /** The wording for OTHER. Ignored, and cleared, when OTHER is not chosen. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  customTaskType?: string;

  /**
   * @deprecated The single type from before `taskTypes`. Still accepted for
   * one release — old values are translated — so a frontend that has not
   * moved yet keeps working. Ignored when `taskTypes` is sent.
   */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  taskType?: string;

  /**
   * Save without issuing it. A draft notifies nobody and is seen by nobody
   * but its author until it is published.
   */
  @IsOptional()
  @IsBoolean()
  isDraft?: boolean;

  @IsOptional()
  @IsEnum(TaskPriority)
  priority?: TaskPriority;

  @IsOptional()
  @IsUUID()
  assignedToId?: string;

  /**
   * Everybody on the task, each in a role — the designer, the account
   * manager, the content creator. When `assignedToId` is left out, the first
   * person here becomes the lead. On PATCH the list replaces the old one.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => TaskAssigneeInputDto)
  assignees?: TaskAssigneeInputDto[];

  /**
   * Left out on purpose in most cases: when it is absent the approver is read
   * from the responsibility matrix for this client and task type.
   */
  @IsOptional()
  @IsUUID()
  approverId?: string;

  @IsOptional()
  @IsEnum(TaskRelatedEntityType)
  relatedEntityType?: TaskRelatedEntityType;

  @ValidateIf((dto) => dto.relatedEntityType !== undefined)
  @IsUUID()
  relatedEntityId?: string;

  /**
   * Position in the post's internal chain. Only accepted on a task linked to
   * a post, and no two tasks on one post may claim the same number.
   */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  sequence?: number;

  @IsOptional()
  @IsDateString()
  dueDate?: string;

  /**
   * Files the user picked in the create form. They are uploaded first and
   * attached with the record in one transaction, so a rejected create leaves
   * no half-attached files behind.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('4', { each: true })
  attachmentFileIds?: string[];

  /** Links put beside the files in the create form. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => AttachmentLinkInputDto)
  attachmentLinks?: AttachmentLinkInputDto[];

  /** Text put beside the files in the create form. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => AttachmentTextInputDto)
  attachmentTexts?: AttachmentTextInputDto[];

  @IsOptional()
  @IsString()
  @MaxLength(3000)
  notes?: string;
}
