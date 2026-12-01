import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

/** `?limit=&offset=` → `{ items, total, limit, offset }`, like the rest of the API. */
export class FinancePageQueryDto {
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

export type Page<T> = {
  items: T[];
  total: number;
  limit: number;
  offset: number;
};

export function pageOf<T>(
  items: T[],
  total: number,
  query: FinancePageQueryDto,
): Page<T> {
  return {
    items,
    total,
    limit: query.limit ?? 25,
    offset: query.offset ?? 0,
  };
}
