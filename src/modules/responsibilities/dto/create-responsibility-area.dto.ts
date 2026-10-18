import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

import {
  CUSTOM_SERVICE_AREA,
  ServiceAreaKey,
  type ServiceAreaOption,
} from '../service-area-catalogue';

export class CreateResponsibilityAreaDto {
  /**
   * The area, picked from the dropdown (GET …/responsibility-areas/options).
   * A listed area brings its own name; OTHER takes the name typed beside it.
   */
  @IsOptional()
  @IsIn([...Object.values(ServiceAreaKey), CUSTOM_SERVICE_AREA], {
    message: `areaKey must be one of the listed service areas, or ${CUSTOM_SERVICE_AREA}`,
  })
  areaKey?: ServiceAreaOption;

  /**
   * Required with OTHER. With a listed area it may be left out — the list
   * names it — and if it is sent it must agree with the list.
   */
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
