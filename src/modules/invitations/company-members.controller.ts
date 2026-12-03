import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';

import { CompanyRoles } from '../../common/decorators/company-roles.decorator';
import { PlatformRoles } from '../../common/decorators/platform-roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { CompanyAccessGuard } from '../../common/guards/company-access.guard';
import { CompanyRolesGuard } from '../../common/guards/company-roles.guard';
import { PlatformRolesGuard } from '../../common/guards/platform-roles.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { RequestUser } from '../auth/types/request-user.type';
import { CompanyMembershipRole } from '../memberships/enums/company-membership-role.enum';
import { CompanyMembershipStatus } from '../memberships/enums/company-membership-status.enum';
import { MemberRemovalService } from '../memberships/member-removal.service';
import { MembershipsService } from '../memberships/memberships.service';
import { PlatformRole } from '../users/enums/platform-role.enum';
import { AddCompanyMemberDto } from './dto/add-company-member.dto';
import { UpdateCompanyMemberDto } from './dto/update-company-member.dto';

/**
 * The request may carry `roles` (a list) or the older `role` (a single value).
 * Everything past this point deals in lists only.
 */
function rolesFrom(dto: {
  roles?: CompanyMembershipRole[];
  role?: CompanyMembershipRole;
}): CompanyMembershipRole[] {
  if (dto.roles?.length) {
    return dto.roles;
  }

  if (dto.role) {
    return [dto.role];
  }

  throw new BadRequestException('Provide at least one role in `roles`');
}

@UseGuards(JwtAuthGuard, CompanyAccessGuard, CompanyRolesGuard)
@CompanyRoles(
  CompanyMembershipRole.ACCOUNT_MANAGER,
  CompanyMembershipRole.SUPPORTER,
)
@Controller('companies/:companyId/members')
export class CompanyMembersController {
  constructor(
    private readonly membershipsService: MembershipsService,
    private readonly memberRemoval: MemberRemovalService,
  ) {}

  /**
   * Put an existing employee on this client.
   *
   * Deciding who works on which client is Solutions management's call, so this
   * one route is narrowed further than the rest of the controller: the
   * class-level guard admits Account Managers, and this extra guard then
   * requires a platform administrator — who bypasses the company role check.
   * Both must pass, so effectively only administrators can staff a client.
   */
  @UseGuards(PlatformRolesGuard)
  @PlatformRoles(PlatformRole.SUPER_ADMIN, PlatformRole.AGENCY_ADMIN)
  @Post()
  addMember(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Body() dto: AddCompanyMemberDto,
    @CurrentUser() currentUser: RequestUser,
  ) {
    return this.membershipsService.assignToCompany({
      companyId,
      userId: dto.userId,
      roles: rolesFrom(dto),
      invitedById: currentUser.id,
    });
  }

  /**
   * Read by everybody who creates tasks, not only Account Managers: the task
   * form picks the people to put on a task from this list, and an Art
   * Director handing design work out has to be able to see the designers.
   */
  @CompanyRoles(
    CompanyMembershipRole.ACCOUNT_MANAGER,
    CompanyMembershipRole.SUPPORTER,
    CompanyMembershipRole.SOCIAL_MEDIA_MANAGER,
    CompanyMembershipRole.ART_DIRECTOR,
    CompanyMembershipRole.MARKETING_MANAGER,
  )
  @Get()
  findMembers(@Param('companyId', ParseUUIDPipe) companyId: string) {
    return this.membershipsService.findAllByCompany(companyId);
  }

  /**
   * What the person still holds on this client — open tasks and steps,
   * reviews waiting on them, open leads — and whether they are the last
   * Account Manager / Supporter. Ask before removing somebody (PO-03).
   */
  @Get(':membershipId/holdings')
  findHoldings(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('membershipId', ParseUUIDPipe) membershipId: string,
  ) {
    return this.memberRemoval.holdings(companyId, membershipId);
  }

  @Patch(':membershipId')
  async updateMember(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('membershipId', ParseUUIDPipe) membershipId: string,
    @Body() dto: UpdateCompanyMemberDto,
    @CurrentUser() currentUser: RequestUser,
  ) {
    const roles =
      dto.roles ?? (dto.role !== undefined ? [dto.role] : undefined);

    if (
      dto.status !== undefined &&
      dto.status !== CompanyMembershipStatus.ACTIVE
    ) {
      await this.memberRemoval.assertMayRemove(
        companyId,
        membershipId,
        currentUser,
      );
    }

    if (roles !== undefined) {
      await this.memberRemoval.assertMayChangeRoles(
        companyId,
        membershipId,
        roles,
      );
    }

    return this.membershipsService.updateMembership(companyId, membershipId, {
      roles,
      status: dto.status,
    });
  }

  @Delete(':membershipId')
  async deactivateMember(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('membershipId', ParseUUIDPipe) membershipId: string,
    @CurrentUser() currentUser: RequestUser,
  ) {
    await this.memberRemoval.assertMayRemove(
      companyId,
      membershipId,
      currentUser,
    );

    return this.membershipsService.deactivateMembership(
      companyId,
      membershipId,
    );
  }
}
