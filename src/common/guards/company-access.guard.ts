import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import type { Response } from 'express';

import {
  RequestUser,
  WorkspaceContext,
} from '../../modules/auth/types/request-user.type';
import { CLIENT_ROLES } from '../../modules/memberships/enums/role-groups';
import { MembershipsService } from '../../modules/memberships/memberships.service';
import { PlatformRole } from '../../modules/users/enums/platform-role.enum';

export const WORKSPACE_HEADER = 'x-workspace-context';

/**
 * Whether a person holding both staff and client roles on a client MUST say
 * which workspace a request is made in. `optional` (the default) is the
 * compatibility mode: without the header such a person is handled as before
 * this rule existed; with it, the header is validated and applied. Switch to
 * `required` once every frontend sends the header — no redeploy needed.
 */
const enforcement = (): 'required' | 'optional' =>
  process.env.WORKSPACE_CONTEXT_ENFORCEMENT === 'required'
    ? 'required'
    : 'optional';

/**
 * Who may reach `/companies/:companyId/…`, and in which workspace (D-1).
 *
 * The workspace is decided here, once per request, from the caller's roles on
 * this company only — never from a role held on another client:
 *
 * - staff roles only → AGENCY; client roles only → CLIENT
 * - both → the `X-Workspace-Context` header must say which; missing → 400
 * - a header asking for a workspace the person does not hold → 403
 * - platform admins → AGENCY
 *
 * Every role check and client filter after this reads the result from
 * `request.user.workspace`.
 */
@Injectable()
export class CompanyAccessGuard implements CanActivate {
  constructor(private readonly membershipsService: MembershipsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{
      user?: RequestUser;
      params?: Record<string, string>;
      header(name: string): string | undefined;
    }>();
    const response = context.switchToHttp().getResponse<Response>();

    const user = request.user;
    const companyId = request.params?.companyId;

    if (!user) {
      return false;
    }

    if (!companyId) {
      return true;
    }

    const asked = this.askedWorkspace(request.header(WORKSPACE_HEADER));

    let workspace: WorkspaceContext | null;

    if (
      user.platformRole === PlatformRole.SUPER_ADMIN ||
      user.platformRole === PlatformRole.AGENCY_ADMIN
    ) {
      workspace = this.choose(asked, true, false);
    } else {
      const roles = await this.membershipsService.findActiveMembershipRoles(
        user.id,
        companyId,
      );

      if (roles.length === 0) {
        throw new ForbiddenException('You do not have access to this company');
      }

      workspace = this.choose(
        asked,
        roles.some((role) => !CLIENT_ROLES.includes(role)),
        roles.some((role) => CLIENT_ROLES.includes(role)),
      );
    }

    // Compatibility mode, mixed account, no header: as before this rule.
    if (workspace === null) {
      return true;
    }

    user.workspace = { companyId, context: workspace };
    response.setHeader('X-Workspace-Context', workspace);

    return true;
  }

  private askedWorkspace(value: string | undefined): WorkspaceContext | null {
    if (value === undefined || value.trim() === '') {
      return null;
    }

    const normalized = value.trim().toUpperCase();

    if (normalized !== 'AGENCY' && normalized !== 'CLIENT') {
      throw new BadRequestException({
        statusCode: 400,
        error: 'Bad Request',
        code: 'WORKSPACE_CONTEXT_INVALID',
        message: 'X-Workspace-Context must be AGENCY or CLIENT',
      });
    }

    return normalized;
  }

  private choose(
    asked: WorkspaceContext | null,
    holdsAgency: boolean,
    holdsClient: boolean,
  ): WorkspaceContext | null {
    if (asked === null) {
      if (holdsAgency && holdsClient) {
        if (enforcement() === 'optional') {
          return null;
        }

        throw new BadRequestException({
          statusCode: 400,
          error: 'Bad Request',
          code: 'WORKSPACE_CONTEXT_REQUIRED',
          message:
            'You work for the agency and for the client here: send X-Workspace-Context (AGENCY or CLIENT)',
          workspaces: ['AGENCY', 'CLIENT'],
        });
      }

      return holdsClient ? 'CLIENT' : 'AGENCY';
    }

    if (
      (asked === 'AGENCY' && !holdsAgency) ||
      (asked === 'CLIENT' && !holdsClient)
    ) {
      throw new ForbiddenException({
        statusCode: 403,
        error: 'Forbidden',
        code: 'WORKSPACE_NOT_HELD',
        message: `You do not hold the ${asked} workspace on this company`,
      });
    }

    return asked;
  }
}
