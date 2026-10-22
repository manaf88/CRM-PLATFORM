import { Controller, Get, UseGuards } from '@nestjs/common';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { RequestUser } from '../auth/types/request-user.type';
import { MembershipsService } from './memberships.service';

/**
 * The clients the signed-in person works on, and what they do on each.
 *
 * What the frontend needs right after sign-in to build the client switcher
 * and decide which buttons to show — without an admin-only members call per
 * client.
 */
@UseGuards(JwtAuthGuard)
@Controller('me')
export class MeMembershipsController {
  constructor(private readonly membershipsService: MembershipsService) {}

  @Get('memberships')
  async findMine(@CurrentUser() currentUser: RequestUser) {
    const memberships =
      await this.membershipsService.findActiveMembershipsForUser(
        currentUser.id,
      );

    return memberships.map((membership) => ({
      membershipId: membership.id,
      companyId: membership.companyId,
      company: membership.company
        ? {
            id: membership.company.id,
            name: membership.company.name,
            status: membership.company.status,
          }
        : null,
      // Every role held on this client, also for rows written before
      // memberships could hold several.
      roles: membership.effectiveRoles,
      status: membership.status,
      createdAt: membership.createdAt,
    }));
  }
}
