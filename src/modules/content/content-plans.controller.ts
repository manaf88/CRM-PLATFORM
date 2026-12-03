import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { CompanyAccessGuard } from '../../common/guards/company-access.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { RequestUser } from '../auth/types/request-user.type';
import { MembershipsService } from '../memberships/memberships.service';
import { ContentPlansService } from './content-plans.service';
import { ContentPlanStatus } from './enums/content-plan-status.enum';

/** Plans the agency is still working on: never shown to client accounts. */
const INTERNAL_PLAN_STATUSES = [
  ContentPlanStatus.DRAFT,
  ContentPlanStatus.INTERNAL_REVIEW,
];
import { CreateContentPlanDto } from './dto/create-content-plan.dto';
import { UpdateContentPlanDto } from './dto/update-content-plan.dto';
import { CompanyRoles } from '../../common/decorators/company-roles.decorator';
import { CompanyRolesGuard } from '../../common/guards/company-roles.guard';
import { CompanyMembershipRole } from '../memberships/enums/company-membership-role.enum';
@UseGuards(JwtAuthGuard, CompanyAccessGuard)
@Controller('companies/:companyId/content-plans')
export class ContentPlansController {
  constructor(
    private readonly contentPlansService: ContentPlansService,
    private readonly membershipsService: MembershipsService,
  ) {}
  @UseGuards(CompanyRolesGuard)
  @CompanyRoles(
    CompanyMembershipRole.ACCOUNT_MANAGER,
    CompanyMembershipRole.SUPPORTER,
    CompanyMembershipRole.SOCIAL_MEDIA_MANAGER,
  )
  @Post()
  create(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Body() dto: CreateContentPlanDto,
    @CurrentUser() currentUser: RequestUser,
  ) {
    return this.contentPlansService.create(companyId, dto, currentUser);
  }

  @Get()
  async findAll(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @CurrentUser() currentUser: RequestUser,
  ) {
    const plans = await this.contentPlansService.findAll(companyId);

    return (await this.membershipsService.isClientOnlyMember(
      currentUser,
      companyId,
    ))
      ? plans.filter((plan) => !INTERNAL_PLAN_STATUSES.includes(plan.status))
      : plans;
  }

  @Get(':contentPlanId')
  async findOne(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('contentPlanId', ParseUUIDPipe) contentPlanId: string,
    @CurrentUser() currentUser: RequestUser,
  ) {
    const plan = await this.contentPlansService.findOne(
      companyId,
      contentPlanId,
    );

    if (
      INTERNAL_PLAN_STATUSES.includes(plan.status) &&
      (await this.membershipsService.isClientOnlyMember(currentUser, companyId))
    ) {
      throw new NotFoundException('Content plan not found');
    }

    return plan;
  }
  @UseGuards(CompanyRolesGuard)
  @CompanyRoles(
    CompanyMembershipRole.ACCOUNT_MANAGER,
    CompanyMembershipRole.SUPPORTER,
    CompanyMembershipRole.SOCIAL_MEDIA_MANAGER,
  )
  @Patch(':contentPlanId')
  update(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('contentPlanId', ParseUUIDPipe) contentPlanId: string,
    @Body() dto: UpdateContentPlanDto,
    @CurrentUser() currentUser: RequestUser,
  ) {
    return this.contentPlansService.update(
      companyId,
      contentPlanId,
      dto,
      currentUser,
    );
  }
}
