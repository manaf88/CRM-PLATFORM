import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { CompanyRoles } from '../../common/decorators/company-roles.decorator';
import { CompanyAccessGuard } from '../../common/guards/company-access.guard';
import { CompanyRolesGuard } from '../../common/guards/company-roles.guard';
import {
  AGENCY_ROLES,
  ALL_COMPANY_ROLES,
} from '../memberships/enums/role-groups';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { RequestUser } from '../auth/types/request-user.type';
import { BrandProfilesService } from './brand-profiles.service';
import { CreateBrandProfileDto } from './dto/create-brand-profile.dto';
import { UpdateBrandProfileDto } from './dto/update-brand-profile.dto';

// Clients read the brand profile; only the agency writes it (BE-17).
@UseGuards(JwtAuthGuard, CompanyAccessGuard, CompanyRolesGuard)
@CompanyRoles(...AGENCY_ROLES)
@Controller('companies/:companyId/brand-profile')
export class BrandProfilesController {
  constructor(private readonly brandProfilesService: BrandProfilesService) {}

  @Post()
  create(
    @Param('companyId') companyId: string,
    @Body() dto: CreateBrandProfileDto,
    @CurrentUser() currentUser: RequestUser,
  ) {
    return this.brandProfilesService.create(companyId, dto, currentUser);
  }

  @CompanyRoles(...ALL_COMPANY_ROLES)
  @Get()
  findOne(@Param('companyId') companyId: string) {
    return this.brandProfilesService.findByCompanyId(companyId);
  }

  @Patch()
  update(
    @Param('companyId') companyId: string,
    @Body() dto: UpdateBrandProfileDto,
    @CurrentUser() currentUser: RequestUser,
  ) {
    return this.brandProfilesService.update(companyId, dto, currentUser);
  }
}
