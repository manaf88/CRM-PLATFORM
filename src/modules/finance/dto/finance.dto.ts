import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

import { FinanceRole } from '../enums/finance-role.enum';
import { FinancialPeriodStatus } from '../enums/finance-status.enum';
import { FinancePageQueryDto } from '../common/pagination';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const upper = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

/** Every edit carries the version the client last read. */
class Versioned {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  version!: number;
}

const CODE = /^[A-Z0-9_]{2,60}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// --------------------------------------------------------------- units

export class CreateFinancialUnitDto {
  @Transform(upper)
  @Matches(/^[A-Z0-9_]{2,20}$/, {
    message: 'code must be 2–20 capital letters, digits or _',
  })
  code!: string;

  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;
}

export class UpdateFinancialUnitDto extends Versioned {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  /** null clears it: the unit uses the agency timezone. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string | null;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

// ----------------------------------------------------------- currencies

export class CreateCurrencyDto {
  @Transform(upper)
  @Matches(/^[A-Z]{3,10}$/, { message: 'code must be 3–10 capital letters' })
  code!: string;

  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(6)
  decimalScale!: number;
}

export class UpdateCurrencyDto extends Versioned {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;

  /** Only while no cashbox uses the currency. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(6)
  decimalScale?: number;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

// ------------------------------------------------------------ cashboxes

export class CreateCashboxDto {
  @IsUUID()
  unitId!: string;

  @Transform(upper)
  @Matches(/^[A-Z]{3,10}$/)
  currencyCode!: string;

  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  /** Decimal string, e.g. "1500.00". Checked against the currency's scale. */
  @IsString()
  openingAmount!: string;

  @Matches(DATE, { message: 'openingEffectiveDate must be YYYY-MM-DD' })
  @IsDateString()
  openingEffectiveDate!: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  openingNote?: string;
}

export class UpdateCashboxDto extends Versioned {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  /** Only before the opening balance is approved. */
  @IsOptional()
  @IsString()
  openingAmount?: string;

  @IsOptional()
  @Matches(DATE, { message: 'openingEffectiveDate must be YYYY-MM-DD' })
  @IsDateString()
  openingEffectiveDate?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  openingNote?: string;
}

export class CashboxActionDto extends Versioned {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  reason?: string;
}

/** Withdraw, deactivate or reactivate: the reason is mandatory (OD-11). */
export class CashboxStatusChangeDto extends Versioned {
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'reason must not be blank' })
  @MaxLength(2000)
  reason!: string;
}

export class FindCashboxesQueryDto extends FinancePageQueryDto {
  @IsOptional()
  @IsUUID()
  unitId?: string;

  @IsOptional()
  @Transform(upper)
  @IsString()
  currencyCode?: string;

  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  includeInactive?: boolean;
}

// ------------------------------------------------------ classifications

export class CreateExpenseCategoryDto {
  @Transform(upper)
  @Matches(CODE, { message: 'code must be 2–60 capital letters, digits or _' })
  code!: string;

  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  label!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  aliases?: string[];
}

export class UpdateExpenseCategoryDto extends Versioned {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  label?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  aliases?: string[];

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class CreateBudgetLineDto {
  @Transform(upper)
  @Matches(CODE, { message: 'code must be 2–60 capital letters, digits or _' })
  code!: string;

  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  label!: string;
}

export class UpdateBudgetLineDto extends Versioned {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  label?: string;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class SetCategoryBudgetLineDto {
  @IsUUID()
  budgetLineId!: string;

  /** From this day on (YYYY-MM-DD). Earlier months keep the old mapping. */
  @Matches(DATE, { message: 'effectiveFrom must be YYYY-MM-DD' })
  @IsDateString()
  effectiveFrom!: string;
}

export class DictionaryQueryDto extends FinancePageQueryDto {
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  includeInactive?: boolean;
}

// --------------------------------------------------------------- periods

export class CreateFinancialPeriodDto {
  @Type(() => Number)
  @IsInt()
  @Min(2000)
  @Max(2100)
  year!: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  month!: number;
}

export class FindPeriodsQueryDto extends FinancePageQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  year?: number;

  @IsOptional()
  @IsEnum(FinancialPeriodStatus)
  status?: FinancialPeriodStatus;
}

// ------------------------------------------------------ role assignments

export class GrantFinanceRoleDto {
  @IsUUID()
  userId!: string;

  @IsEnum(FinanceRole)
  role!: FinanceRole;

  /** Left out: every unit. Never sent for GENERAL_MANAGER (OD-14). */
  @IsOptional()
  @IsUUID()
  unitId?: string;

  /** Mandatory, not blank (OD-14). Kept on the assignment and in the audit log. */
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'reason must not be blank' })
  @MaxLength(2000)
  reason!: string;
}

export class RevokeFinanceRoleDto {
  /** Mandatory, not blank (OD-14). Kept on the assignment and in the audit log. */
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'reason must not be blank' })
  @MaxLength(2000)
  reason!: string;
}

/** CQ-38: staff a role manager may appoint. */
export class EligibleUsersQueryDto extends FinancePageQueryDto {
  /** Part of the name or e-mail. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(120)
  q?: string;

  /** The role about to be granted; must be one the caller may grant. */
  @IsOptional()
  @IsEnum(FinanceRole)
  role?: FinanceRole;
}

export class FindRoleAssignmentsQueryDto extends FinancePageQueryDto {
  @IsOptional()
  @IsUUID()
  userId?: string;

  @IsOptional()
  @IsEnum(FinanceRole)
  role?: FinanceRole;

  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  includeRevoked?: boolean;
}
