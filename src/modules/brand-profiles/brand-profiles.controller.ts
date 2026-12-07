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
import { clientBrandView } from '../../common/client-views';
import { MembershipsService } from '../memberships/memberships.service';
import { BrandProfilesService } from './brand-profiles.service';
import { CreateBrandProfileDto } from './dto/create-brand-profile.dto';
import { UpdateBrandProfileDto } from './dto/update-brand-profile.dto';

// Clients read the brand profile; only the agency writes it (BE-17).
@UseGuards(JwtAuthGuard, CompanyAccessGuard, CompanyRolesGuard)
@CompanyRoles(...AGENCY_ROLES)
@Controller('companies/:companyId/brand-profile')
export class BrandProfilesController {
  constructor(
    private readonly brandProfilesService: BrandProfilesService,
    private readonly membershipsService: MembershipsService,
  ) {}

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
  async findOne(
    @Param('companyId') companyId: string,
    @CurrentUser() currentUser: RequestUser,
  ) {
    const profile = await this.brandProfilesService.findByCompanyId(companyId);

    // D-5: the client's people get approved brand information only.
    return profile &&
      (await this.membershipsService.isClientOnlyMember(currentUser, companyId))
      ? clientBrandView(profile)
      : profile;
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
