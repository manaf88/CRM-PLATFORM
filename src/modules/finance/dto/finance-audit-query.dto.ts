import {
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

import { FinancePageQueryDto } from '../common/pagination';

export class FinanceAuditQueryDto extends FinancePageQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(60)
  entityType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  entityId?: string;

  @IsOptional()
  @IsUUID()
  actorUserId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  correlationId?: string;

  /** ISO timestamp, inclusive. */
  @IsOptional()
  @IsISO8601()
  from?: string;

  /** ISO timestamp, exclusive. */
  @IsOptional()
  @IsISO8601()
  to?: string;
}
