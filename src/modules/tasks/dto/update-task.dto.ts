import { OmitType, PartialType } from '@nestjs/mapped-types';

import { CreateTaskDto } from './create-task.dto';

/**
 * Everything a create takes, except what has its own door: a draft is issued
 * with POST /publish-draft, and attachments are added on the attachments
 * routes once the task exists.
 */
export class UpdateTaskDto extends PartialType(
  OmitType(CreateTaskDto, [
    'isDraft',
    'attachmentFileIds',
    'attachmentLinks',
    'attachmentTexts',
  ] as const),
) {}
