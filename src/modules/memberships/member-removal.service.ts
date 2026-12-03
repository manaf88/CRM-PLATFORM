import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';

import { RequestUser } from '../auth/types/request-user.type';
import { PlatformRole } from '../users/enums/platform-role.enum';
import { CompanyMembership } from './entities/company-membership.entity';
import { CompanyMembershipRole } from './enums/company-membership-role.enum';
import { CompanyMembershipStatus } from './enums/company-membership-status.enum';
import { RESPONSIBLE_ROLES } from './enums/role-groups';
import { MembershipsService } from './memberships.service';

export type MemberHoldings = {
  openTaskSteps: {
    taskId: string;
    title: string;
    stepOrder: number | null;
    role: string | null;
    status: string;
  }[];
  heldReviews: { taskId: string; title: string; stepOrder: number | null }[];
  openLeads: { leadId: string; name: string; status: string }[];
  isLastResponsible: boolean;
};

/**
 * Taking somebody off a client (PO-03): never the last person answering for
 * it, never yourself unless you are an admin, and never while they still hold
 * work — that is handed on first, so nothing is left with somebody who can no
 * longer act on it.
 */
@Injectable()
export class MemberRemovalService {
  constructor(
    private readonly membershipsService: MembershipsService,
    private readonly dataSource: DataSource,
  ) {}

  async holdings(
    companyId: string,
    membershipId: string,
  ): Promise<MemberHoldings> {
    const membership = await this.require(companyId, membershipId);

    return this.holdingsOf(membership);
  }

  /** Before DELETE, or a status change away from ACTIVE. */
  async assertMayRemove(
    companyId: string,
    membershipId: string,
    actor: RequestUser,
  ): Promise<void> {
    const membership = await this.require(companyId, membershipId);

    if (membership.status !== CompanyMembershipStatus.ACTIVE) {
      return;
    }

    if (membership.userId === actor.id && !this.isAdmin(actor)) {
      throw new ConflictException({
        statusCode: 409,
        error: 'Conflict',
        code: 'CANNOT_REMOVE_SELF',
        message: 'You cannot remove yourself from this client',
      });
    }

    const holdings = await this.holdingsOf(membership);

    if (holdings.isLastResponsible) {
      throw this.lastResponsible();
    }

    if (
      holdings.openTaskSteps.length > 0 ||
      holdings.heldReviews.length > 0 ||
      holdings.openLeads.length > 0
    ) {
      throw new ConflictException({
        statusCode: 409,
        error: 'Conflict',
        code: 'MEMBER_HAS_OPEN_WORK',
        message:
          'Reassign this person’s open tasks, reviews and leads before removing them',
        holdings,
      });
    }
  }

  /** Before a role change: the last Account Manager / Supporter keeps one. */
  async assertMayChangeRoles(
    companyId: string,
    membershipId: string,
    roles: CompanyMembershipRole[],
  ): Promise<void> {
    const membership = await this.require(companyId, membershipId);

    if (
      membership.status === CompanyMembershipStatus.ACTIVE &&
      !roles.some((role) => RESPONSIBLE_ROLES.includes(role)) &&
      (await this.isLastResponsible(membership))
    ) {
      throw this.lastResponsible();
    }
  }

  // ----------------------------------------------------------------- helpers

  private async holdingsOf(
    membership: CompanyMembership,
  ): Promise<MemberHoldings> {
    const params = [membership.companyId, membership.userId];

    type Step = MemberHoldings['openTaskSteps'][number];
    type Review = MemberHoldings['heldReviews'][number];
    type HeldLead = MemberHoldings['openLeads'][number];

    const [steps, plainTasks, stepReviews, plainReviews, leads] =
      await Promise.all([
        this.dataSource.query<Step[]>(
          `SELECT t.id AS "taskId", t.title, ta.step_order AS "stepOrder",
                  ta.role::text AS role, ta.status::text AS status
           FROM task_assignees ta
           JOIN tasks t ON t.id = ta.task_id
           WHERE ta.company_id = $1 AND ta.user_id = $2
             AND ta.status <> 'DONE'
             AND t.status NOT IN ('DONE', 'CANCELED')
           ORDER BY t.title, ta.step_order`,
          params,
        ),
        this.dataSource.query<Step[]>(
          `SELECT t.id AS "taskId", t.title, NULL::int AS "stepOrder",
                  NULL::text AS role, t.status::text AS status
           FROM tasks t
           WHERE t.company_id = $1 AND t.assigned_to_id = $2
             AND t.status NOT IN ('DONE', 'CANCELED')
             AND NOT EXISTS (SELECT 1 FROM task_assignees ta WHERE ta.task_id = t.id)
           ORDER BY t.title`,
          params,
        ),
        this.dataSource.query<Review[]>(
          `SELECT t.id AS "taskId", t.title, ta.step_order AS "stepOrder"
           FROM task_assignees ta
           JOIN tasks t ON t.id = ta.task_id
           WHERE ta.company_id = $1 AND ta.approver_id = $2
             AND ta.status <> 'DONE'
             AND t.status NOT IN ('DONE', 'CANCELED')
           GROUP BY t.id, t.title, ta.step_order
           ORDER BY t.title, ta.step_order`,
          params,
        ),
        this.dataSource.query<Review[]>(
          `SELECT t.id AS "taskId", t.title, NULL::int AS "stepOrder"
           FROM tasks t
           WHERE t.company_id = $1 AND t.approver_id = $2
             AND t.status NOT IN ('DONE', 'CANCELED')
             AND NOT EXISTS (SELECT 1 FROM task_assignees ta WHERE ta.task_id = t.id)
           ORDER BY t.title`,
          params,
        ),
        this.dataSource.query<HeldLead[]>(
          `SELECT l.id AS "leadId", l.name, l.status::text AS status
           FROM leads l
           WHERE l.company_id = $1 AND l.assigned_to_id = $2
             AND l.status NOT IN ('WON', 'LOST')
           ORDER BY l.name`,
          params,
        ),
      ]);

    return {
      openTaskSteps: [...steps, ...plainTasks],
      heldReviews: [...stepReviews, ...plainReviews],
      openLeads: leads,
      isLastResponsible: await this.isLastResponsible(membership),
    };
  }

  /** Holds AM / Supporter, and nobody else active on the client does. */
  private async isLastResponsible(
    membership: CompanyMembership,
  ): Promise<boolean> {
    if (
      membership.status !== CompanyMembershipStatus.ACTIVE ||
      !membership.effectiveRoles.some((role) =>
        RESPONSIBLE_ROLES.includes(role),
      )
    ) {
      return false;
    }

    const others = await this.membershipsService.findActiveMembersByRoles(
      membership.companyId,
      RESPONSIBLE_ROLES,
    );

    return !others.some((other) => other.id !== membership.id);
  }

  private async require(
    companyId: string,
    membershipId: string,
  ): Promise<CompanyMembership> {
    const membership = await this.membershipsService.findOneByIdForCompany(
      companyId,
      membershipId,
    );

    if (!membership) {
      throw new NotFoundException('Membership not found');
    }

    return membership;
  }

  private lastResponsible() {
    return new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      code: 'LAST_RESPONSIBLE',
      message:
        'This client must keep at least one active Account Manager or Supporter',
    });
  }

  private isAdmin(user: RequestUser): boolean {
    return (
      user.platformRole === PlatformRole.SUPER_ADMIN ||
      user.platformRole === PlatformRole.AGENCY_ADMIN
    );
  }
}
