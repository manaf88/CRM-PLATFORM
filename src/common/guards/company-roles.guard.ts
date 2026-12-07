import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { COMPANY_ROLES_KEY } from '../decorators/company-roles.decorator';
import { RequestUser } from '../../modules/auth/types/request-user.type';
import { CLIENT_ROLES } from '../../modules/memberships/enums/role-groups';
import { MembershipsService } from '../../modules/memberships/memberships.service';
import { CompanyMembershipRole } from '../../modules/memberships/enums/company-membership-role.enum';
import { PlatformRole } from '../../modules/users/enums/platform-role.enum';

@Injectable()
export class CompanyRolesGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly membershipsService: MembershipsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredRoles = this.reflector.getAllAndOverride<
      CompanyMembershipRole[]
    >(COMPANY_ROLES_KEY, [context.getHandler(), context.getClass()]);

    if (!requiredRoles || requiredRoles.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest<{
      user?: RequestUser;
      params?: Record<string, string>;
    }>();
    const user = request.user;
    const companyId = request.params?.companyId;

    if (!user || !companyId) {
      return false;
    }

    if (user.platformRole === PlatformRole.SUPER_ADMIN) {
      return true;
    }

    if (user.platformRole === PlatformRole.AGENCY_ADMIN) {
      return true;
    }

    const allRoles = await this.membershipsService.findActiveMembershipRoles(
      user.id,
      companyId,
    );

    // Only the roles of the request's workspace count (D-1): a Designer who
    // is also Client Owner acts as a Client Owner in the client workspace and
    // as a Designer in the agency one — never as both at once.
    const workspace =
      user.workspace && user.workspace.companyId === companyId
        ? user.workspace.context
        : null;
    const heldRoles = allRoles.filter((role) =>
      workspace === 'CLIENT'
        ? CLIENT_ROLES.includes(role)
        : workspace === 'AGENCY'
          ? !CLIENT_ROLES.includes(role)
          : true,
    );

    // Somebody wearing several hats on a client passes if any one of them
    // allows the action.
    const allowed = heldRoles.some((role) => requiredRoles.includes(role));

    if (!allowed) {
      throw new ForbiddenException(
        'You do not have the required role for this company action',
      );
    }

    return true;
  }
}
