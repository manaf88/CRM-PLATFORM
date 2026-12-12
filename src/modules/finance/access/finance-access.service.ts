import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';

import { RequestUser } from '../../auth/types/request-user.type';
import { CompanyMembershipRole } from '../../memberships/enums/company-membership-role.enum';
import { MembershipsService } from '../../memberships/memberships.service';
import { PlatformRole } from '../../users/enums/platform-role.enum';
import { FinanceRoleAssignment } from '../entities/finance-role-assignment.entity';
import { FinanceAction } from '../enums/finance-action.enum';
import { FinanceRole } from '../enums/finance-role.enum';
import {
  EMPLOYEE_ACTIONS,
  FINANCE_FEATURES,
  FINANCE_ROLE_ACTIONS,
  GENERAL_MANAGER_GRANTS,
  SUPER_ADMIN_GRANTS,
  UNIT_SCOPED_ACTIONS,
} from './finance-permissions';

/** Every unit, for an action granted without a unit limit. */
export const ALL_UNITS = 'ALL' as const;

export type UnitScope = typeof ALL_UNITS | string[];

/**
 * What one signed-in person may do in finance, worked out once per request
 * from their finance role assignments. Nothing here comes from the client.
 */
export class FinanceAccess {
  constructor(
    readonly userId: string,
    readonly isEmployee: boolean,
    readonly assignments: { role: FinanceRole; unitId: string | null }[],
    /** Platform Super Admin: appoints General Managers, nothing else here. */
    readonly isSuperAdmin = false,
  ) {}

  /**
   * The finance roles this person may grant and revoke (OD-14), from the
   * authority they actually hold. Dual authority adds up; neither escalates
   * the other.
   */
  grantableRoles(): FinanceRole[] {
    const roles = new Set<FinanceRole>();

    if (this.isSuperAdmin) {
      SUPER_ADMIN_GRANTS.forEach((role) => roles.add(role));
    }

    if (this.holdsGlobalGeneralManager()) {
      GENERAL_MANAGER_GRANTS.forEach((role) => roles.add(role));
    }

    return [...roles];
  }

  holdsGlobalGeneralManager(): boolean {
    return this.assignments.some(
      (a) => a.role === FinanceRole.GENERAL_MANAGER && a.unitId === null,
    );
  }

  get roles(): FinanceRole[] {
    return [...new Set(this.assignments.map((a) => a.role))];
  }

  /** Units the action reaches: ALL, a list, or [] for none at all. */
  unitsFor(action: FinanceAction): UnitScope {
    // Role assignment follows authority, not the role table (OD-14).
    if (action === FinanceAction.MANAGE_ROLE_ASSIGNMENTS) {
      return this.grantableRoles().length > 0 ? ALL_UNITS : [];
    }

    if (this.isEmployee && EMPLOYEE_ACTIONS.includes(action)) {
      return ALL_UNITS;
    }

    const granting = this.assignments.filter((a) =>
      FINANCE_ROLE_ACTIONS[a.role].includes(action),
    );

    if (granting.length === 0) {
      return [];
    }

    if (
      !UNIT_SCOPED_ACTIONS.includes(action) ||
      granting.some((a) => a.unitId === null)
    ) {
      return ALL_UNITS;
    }

    return [...new Set(granting.map((a) => a.unitId as string))];
  }

  /** May do `action` at all — for some unit at least. */
  can(action: FinanceAction): boolean {
    const scope = this.unitsFor(action);

    return scope === ALL_UNITS || scope.length > 0;
  }

  /** May do `action` on a record of `unitId`. */
  canInUnit(action: FinanceAction, unitId: string): boolean {
    const scope = this.unitsFor(action);

    return scope === ALL_UNITS || scope.includes(unitId);
  }

  /** Everything this person may do, with its unit reach — for the frontend. */
  describe() {
    const actions = Object.values(FinanceAction)
      .filter((action) => this.can(action))
      .map((action) => ({ action, units: this.unitsFor(action) }));

    return {
      userId: this.userId,
      isEmployee: this.isEmployee,
      roles: this.assignments.map((a) => ({
        role: a.role,
        unitId: a.unitId,
      })),
      actions,
      // OD-14: which roles this caller may grant and revoke, and for what scope.
      roleAdministration: {
        grantableRoles: this.grantableRoles().map((role) => ({
          role,
          scopes:
            role === FinanceRole.GENERAL_MANAGER
              ? ['GLOBAL']
              : ['GLOBAL', 'UNIT'],
        })),
      },
      features: FINANCE_FEATURES,
    };
  }
}

@Injectable()
export class FinanceAccessService {
  constructor(
    @InjectRepository(FinanceRoleAssignment)
    private readonly assignmentsRepository: Repository<FinanceRoleAssignment>,
    private readonly membershipsService: MembershipsService,
  ) {}

  async resolve(user: RequestUser): Promise<FinanceAccess> {
    const assignments = await this.assignmentsRepository.find({
      where: { userId: user.id, revokedAt: IsNull() },
      select: { role: true, unitId: true },
    });

    return new FinanceAccess(
      user.id,
      await this.isEmployee(user.id, user.platformRole),
      assignments.map((a) => ({ role: a.role, unitId: a.unitId })),
      user.platformRole === PlatformRole.SUPER_ADMIN,
    );
  }

  /**
   * Staff, not a client contact: an admin, somebody holding an agency role on
   * any client, or a new hire on no client yet. The same rule the employees
   * list uses.
   */
  async isEmployee(
    userId: string,
    platformRole: PlatformRole,
  ): Promise<boolean> {
    if (platformRole !== PlatformRole.USER) {
      return true;
    }

    const memberships =
      await this.membershipsService.findActiveMembershipsForUser(userId);

    if (memberships.length === 0) {
      return true;
    }

    return memberships.some((membership) =>
      membership.effectiveRoles.some(
        (role) =>
          role !== CompanyMembershipRole.CLIENT_OWNER &&
          role !== CompanyMembershipRole.CLIENT_REVIEWER,
      ),
    );
  }
}
