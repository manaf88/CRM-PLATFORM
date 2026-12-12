import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Matches,
  Max,
  Min,
} from 'class-validator';

import { TaskAssigneeRole } from '../../tasks/enums/task-assignee-role.enum';

/** One person's part in one task, as the workload counts it (handoff 3.3). */
export const WORKLOAD_STATES = [
  'TODO',
  'IN_PROGRESS',
  'AWAITING_REVIEW',
  'BLOCKED',
  'UPCOMING',
  'COMPLETED',
] as const;

export type WorkloadState = (typeof WORKLOAD_STATES)[number];

const DAY = /^\d{4}-\d{2}-\d{2}$/;

const commaList = ({ value }: { value: unknown }) =>
  typeof value === 'string'
    ? value.split(',').map((part) => part.trim())
    : value;

/** page, limit, order — what every workload route takes. */
class WorkloadPageDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';

  @IsOptional()
  @IsUUID()
  clientId?: string;
}

/** The filters of WL-1 and WL-2 (handoff 4.1). */
class WorkloadFilterDto extends WorkloadPageDto {
  @IsOptional()
  @IsEnum(TaskAssigneeRole)
  role?: TaskAssigneeRole;

  /** Comma list; any of them. */
  @IsOptional()
  @Transform(commaList)
  @IsArray()
  @ArrayMinSize(1)
  @IsIn(WORKLOAD_STATES, { each: true })
  state?: WorkloadState[];

  /** Overdue only: every outstanding overdue assignment, whatever the period. */
  @IsOptional()
  @IsIn(['true', 'false'])
  overdue?: 'true' | 'false';

  /** No due date: every unfinished assignment whose task has none. */
  @IsOptional()
  @IsIn(['true', 'false'])
  noDueDate?: 'true' | 'false';

  /** Calendar day in the agency timezone, inclusive. */
  @IsOptional()
  @Matches(DAY, { message: 'from must be YYYY-MM-DD' })
  from?: string;

  /** Calendar day in the agency timezone, inclusive. */
  @IsOptional()
  @Matches(DAY, { message: 'to must be YYYY-MM-DD' })
  to?: string;

  /** All time. */
  @IsOptional()
  @IsIn(['ALL'])
  period?: 'ALL';
}

export const WORKLOAD_SUMMARY_SORTS = [
  'name',
  'open',
  'todo',
  'inProgress',
  'awaitingReview',
  'blocked',
  'upcoming',
  'completed',
  'overdue',
  'pendingReviews',
] as const;

/** WL-1 `GET /api/admin/workload`. */
export class WorkloadSummaryQueryDto extends WorkloadFilterDto {
  /** Only this employee, even if the listing rule would leave them out. */
  @IsOptional()
  @IsUUID()
  employeeId?: string;

  @IsOptional()
  @IsIn(WORKLOAD_SUMMARY_SORTS)
  sort?: (typeof WORKLOAD_SUMMARY_SORTS)[number];
}

export const WORKLOAD_ASSIGNMENT_SORTS = [
  'dueDate',
  'priority',
  'client',
  'state',
  'title',
  'completedAt',
] as const;

/** WL-2 `GET /api/admin/workload/employees/:employeeId/assignments`. */
export class WorkloadAssignmentsQueryDto extends WorkloadFilterDto {
  @IsOptional()
  @IsIn(WORKLOAD_ASSIGNMENT_SORTS)
  sort?: (typeof WORKLOAD_ASSIGNMENT_SORTS)[number];
}

export const WORKLOAD_REVIEW_SORTS = [
  'waitingSince',
  'dueDate',
  'priority',
  'client',
] as const;

/** WL-3 `GET /api/admin/workload/employees/:employeeId/reviews`. No date filter: reviews are always current. */
export class WorkloadReviewsQueryDto extends WorkloadPageDto {
  @IsOptional()
  @IsIn(WORKLOAD_REVIEW_SORTS)
  sort?: (typeof WORKLOAD_REVIEW_SORTS)[number];
}
