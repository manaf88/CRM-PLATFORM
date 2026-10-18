import { Transform } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

import { TaskType } from '../enums/task-type.enum';

/** Splits `?taskTypes=DESIGN,REELS` and repeated `?taskTypes=` alike. */
const toList = ({ value }: { value: unknown }): unknown => {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }

  const values = Array.isArray(value) ? value : [value];

  return values
    .flatMap((item) => String(item).split(','))
    .map((item) => item.trim())
    .filter(Boolean);
};

export class ResolveApproverQueryDto {
  @IsOptional()
  @Transform(toList)
  @IsArray()
  @ArrayMinSize(1)
  @IsEnum(TaskType, { each: true })
  taskTypes?: TaskType[];

  /** @deprecated single type; translated like the create endpoint does. */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  taskType?: string;
}
