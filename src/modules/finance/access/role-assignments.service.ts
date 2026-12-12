import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, IsNull, Repository } from 'typeorm';

import { CLIENT_ROLES } from '../../memberships/enums/role-groups';
import { User } from '../../users/entities/user.entity';
import { UserStatus } from '../../users/enums/user-status.enum';
import { FinanceAuditService } from '../audit/finance-audit.service';
import { FinanceActor } from '../common/finance-actor';
import { financeErrors, isUniqueViolation } from '../common/finance-errors';
import { pageOf } from '../common/pagination';
import {
  EligibleUsersQueryDto,
  FindRoleAssignmentsQueryDto,
  GrantFinanceRoleDto,
  RevokeFinanceRoleDto,
} from '../dto/finance.dto';
import { FinanceRoleAssignment } from '../entities/finance-role-assignment.entity';
import { FinancialUnit } from '../entities/financial-unit.entity';
import { FinanceErrorCode } from '../enums/finance-error-code.enum';
import { FinanceRole } from '../enums/finance-role.enum';
import { FinanceAccess, FinanceAccessService } from './finance-access.service';

/**
 * Who holds which finance role (FIN-BE-003), under OD-14:
 * - a Super Admin grants and revokes General Manager only, for every unit;
 * - a global General Manager grants and revokes FM, ACC and CSH only;
 * - every grant and revoke states a reason;
 * - the last active global General Manager cannot be revoked until a
 *   replacement is appointed.
 */
@Injectable()
export class RoleAssignmentsService {
  constructor(
    @InjectRepository(FinanceRoleAssignment)
    private readonly assignmentsRepository: Repository<FinanceRoleAssignment>,
    private readonly dataSource: DataSource,
    private readonly audit: FinanceAuditService,
    private readonly accessService: FinanceAccessService,
  ) {}

  /** Only the roles the caller administers: role metadata, no finance data. */
  async findAll(query: FindRoleAssignmentsQueryDto, access: FinanceAccess) {
    const roles = access.grantableRoles();

    if (query.role && !roles.includes(query.role)) {
      return pageOf([], 0, query);
    }

    const qb = this.assignmentsRepository
      .createQueryBuilder('a')
      .leftJoin('a.user', 'user')
      .addSelect(['user.id', 'user.fullName', 'user.email', 'user.status'])
      .leftJoinAndSelect('a.unit', 'unit')
      .where('a.role IN (:...roles)', { roles })
      .orderBy('a.grantedAt', 'DESC')
      .addOrderBy('a.id', 'DESC')
      .take(query.limit ?? 25)
      .skip(query.offset ?? 0);

    if (!query.includeRevoked) qb.andWhere('a.revokedAt IS NULL');
    if (query.userId)
      qb.andWhere('a.userId = :userId', { userId: query.userId });
    if (query.role) qb.andWhere('a.role = :role', { role: query.role });

    const [items, total] = await qb.getManyAndCount();

    return pageOf(items, total, query);
  }

  /**
   * CQ-38: active staff the caller may appoint — searchable, paged, minimum
   * fields. Never the caller, never a client contact, never an inactive
   * account. The grant itself checks all of this again.
   */
  async findEligibleUsers(query: EligibleUsersQueryDto, access: FinanceAccess) {
    if (query.role) {
      this.assertManageable(access, query.role);
    }

    const limit = query.limit ?? 25;
    const offset = query.offset ?? 0;
    const params: unknown[] = [UserStatus.ACTIVE, access.userId];
    let search = '';

    if (query.q) {
      params.push(`%${query.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
      search = `AND (u.full_name ILIKE $${params.length} OR u.email ILIKE $${params.length})`;
    }

    const clientRoles = CLIENT_ROLES.map((role) => `'${role}'`).join(', ');
    // The rule of FinanceAccessService.isEmployee, in SQL.
    const from = `
      FROM users u
     WHERE u.status = $1 AND u.id <> $2 ${search}
       AND (u.platform_role::text <> 'USER'
            OR NOT EXISTS (SELECT 1 FROM company_memberships m
                            WHERE m.user_id = u.id AND m.status = 'ACTIVE')
            OR EXISTS (SELECT 1 FROM company_memberships m
                       CROSS JOIN LATERAL unnest(
                         CASE WHEN cardinality(m.roles) > 0 THEN m.roles::text[]
                              ELSE ARRAY[m.role::text] END) AS r(role)
                        WHERE m.user_id = u.id AND m.status = 'ACTIVE'
                          AND r.role NOT IN (${clientRoles})))`;

    const [items, count] = await Promise.all([
      this.dataSource.query<{ id: string; fullName: string; email: string }[]>(
        `SELECT u.id, u.full_name AS "fullName", u.email ${from}
          ORDER BY u.full_name ASC, u.id ASC
          LIMIT ${limit} OFFSET ${offset}`,
        params,
      ),
      this.dataSource.query<{ total: string }[]>(
        `SELECT COUNT(*) AS total ${from}`,
        params,
      ),
    ]);

    return pageOf(items, Number(count[0]?.total ?? 0), query);
  }

  async grant(dto: GrantFinanceRoleDto, actor: FinanceActor) {
    this.assertManageable(actor.access, dto.role);

    if (dto.role === FinanceRole.GENERAL_MANAGER && dto.unitId) {
      throw financeErrors.invalid(
        FinanceErrorCode.INVALID_GM_SCOPE,
        'General Manager is granted for every unit, never for one',
      );
    }

    // Nobody hands themselves finance powers, admins included.
    if (dto.userId === actor.access.userId) {
      throw financeErrors.forbidden(
        'You cannot grant a finance role to yourself',
        {
          code: FinanceErrorCode.SELF_ASSIGNMENT,
        },
      );
    }

    try {
      return await this.dataSource.transaction(async (manager) => {
        const user = await manager.getRepository(User).findOne({
          where: { id: dto.userId },
          select: { id: true, platformRole: true, status: true },
        });

        if (!user) {
          throw financeErrors.notFound('User');
        }

        if (
          user.status !== UserStatus.ACTIVE ||
          !(await this.accessService.isEmployee(user.id, user.platformRole))
        ) {
          throw financeErrors.invalid(
            FinanceErrorCode.NOT_AN_EMPLOYEE,
            'Finance roles go to active staff accounts only, never to client contacts',
            { userId: dto.userId },
          );
        }

        if (dto.unitId) {
          const unit = await manager
            .getRepository(FinancialUnit)
            .findOne({ where: { id: dto.unitId } });

          if (!unit || !unit.active) {
            throw financeErrors.invalid(
              FinanceErrorCode.INVALID_UNIT,
              'Unknown or inactive financial unit',
              { unitId: dto.unitId },
            );
          }
        }

        const repository = manager.getRepository(FinanceRoleAssignment);
        const assignment = await repository.save(
          repository.create({
            userId: dto.userId,
            role: dto.role,
            unitId: dto.unitId ?? null,
            scopeKey: dto.unitId ?? 'ALL',
            grantedById: actor.access.userId,
            grantReason: dto.reason,
          }),
        );

        await this.audit.record(manager, {
          actorUserId: actor.access.userId,
          action: 'FINANCE_ROLE_GRANTED',
          entityType: 'FINANCE_ROLE_ASSIGNMENT',
          entityId: assignment.id,
          unitId: assignment.unitId,
          correlationId: actor.correlationId,
          reason: dto.reason,
          after: {
            userId: assignment.userId,
            role: assignment.role,
            unitId: assignment.unitId,
          },
        });

        return assignment;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw financeErrors.conflict(
          FinanceErrorCode.DUPLICATE_ASSIGNMENT,
          'This person already holds that role for that scope',
        );
      }

      throw error;
    }
  }

  async revoke(id: string, dto: RevokeFinanceRoleDto, actor: FinanceActor) {
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(FinanceRoleAssignment);

      // Unlocked first read, only to know whether the GM rule applies.
      const peek = await repository.findOne({
        where: { id, revokedAt: IsNull() },
        select: { id: true, role: true, unitId: true },
      });

      if (!peek) {
        throw financeErrors.notFound('Active role assignment');
      }

      this.assertManageable(actor.access, peek.role);

      const globalGm =
        peek.role === FinanceRole.GENERAL_MANAGER && peek.unitId === null;

      // Every active global GM row is locked, in one order, before the
      // count: two revocations at once cannot both see "one more left".
      if (globalGm) {
        await this.lockGlobalGeneralManagers(manager);
      }

      const assignment = await repository.findOne({
        where: { id, revokedAt: IsNull() },
        lock: { mode: 'pessimistic_write' },
      });

      if (!assignment) {
        throw financeErrors.notFound('Active role assignment');
      }

      if (globalGm && !(await this.anotherGeneralManager(manager, id))) {
        throw financeErrors.conflict(
          FinanceErrorCode.LAST_GENERAL_MANAGER,
          'This is the last active General Manager. Appoint a replacement first.',
        );
      }

      assignment.revokedAt = new Date();
      assignment.revokedById = actor.access.userId;
      assignment.revokeReason = dto.reason;

      const saved = await repository.save(assignment);

      await this.audit.record(manager, {
        actorUserId: actor.access.userId,
        action: 'FINANCE_ROLE_REVOKED',
        entityType: 'FINANCE_ROLE_ASSIGNMENT',
        entityId: saved.id,
        unitId: saved.unitId,
        correlationId: actor.correlationId,
        reason: dto.reason,
        before: {
          userId: saved.userId,
          role: saved.role,
          unitId: saved.unitId,
        },
      });

      return saved;
    });
  }

  // --------------------------------------------------------------- helpers

  private assertManageable(access: FinanceAccess, role: FinanceRole): void {
    if (!access.grantableRoles().includes(role)) {
      throw financeErrors.forbidden(
        role === FinanceRole.GENERAL_MANAGER
          ? 'General Managers are appointed and removed by a Super Admin'
          : 'Finance Managers, Accountants and Cashiers are appointed and removed by a General Manager',
        { code: FinanceErrorCode.ROLE_NOT_MANAGEABLE, role },
      );
    }
  }

  private async lockGlobalGeneralManagers(
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `SELECT id FROM finance_role_assignments
        WHERE role = 'GENERAL_MANAGER' AND unit_id IS NULL AND revoked_at IS NULL
        ORDER BY id
          FOR UPDATE`,
    );
  }

  /** Another active global GM held by an active account. */
  private async anotherGeneralManager(
    manager: EntityManager,
    exceptId: string,
  ): Promise<boolean> {
    const rows = await manager.query<{ n: string }[]>(
      `SELECT COUNT(*) AS n
         FROM finance_role_assignments a
         JOIN users u ON u.id = a.user_id
        WHERE a.role = 'GENERAL_MANAGER' AND a.unit_id IS NULL
          AND a.revoked_at IS NULL AND a.id <> $1 AND u.status = 'ACTIVE'`,
      [exceptId],
    );

    return Number(rows[0]?.n ?? 0) > 0;
  }
}
