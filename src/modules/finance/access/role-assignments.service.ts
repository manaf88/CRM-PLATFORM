import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, Repository } from 'typeorm';

import { User } from '../../users/entities/user.entity';
import { UserStatus } from '../../users/enums/user-status.enum';
import { FinanceAuditService } from '../audit/finance-audit.service';
import { FinanceActor } from '../common/finance-actor';
import { financeErrors, isUniqueViolation } from '../common/finance-errors';
import { pageOf } from '../common/pagination';
import {
  FindRoleAssignmentsQueryDto,
  GrantFinanceRoleDto,
  RevokeFinanceRoleDto,
} from '../dto/finance.dto';
import { FinanceRoleAssignment } from '../entities/finance-role-assignment.entity';
import { FinancialUnit } from '../entities/financial-unit.entity';
import { FinanceErrorCode } from '../enums/finance-error-code.enum';
import { FinanceAccessService } from './finance-access.service';

/** Who holds which finance role (FIN-BE-003). */
@Injectable()
export class RoleAssignmentsService {
  constructor(
    @InjectRepository(FinanceRoleAssignment)
    private readonly assignmentsRepository: Repository<FinanceRoleAssignment>,
    private readonly dataSource: DataSource,
    private readonly audit: FinanceAuditService,
    private readonly accessService: FinanceAccessService,
  ) {}

  async findAll(query: FindRoleAssignmentsQueryDto) {
    const qb = this.assignmentsRepository
      .createQueryBuilder('a')
      .leftJoin('a.user', 'user')
      .addSelect(['user.id', 'user.fullName', 'user.email', 'user.status'])
      .leftJoinAndSelect('a.unit', 'unit')
      .orderBy('a.grantedAt', 'DESC')
      .take(query.limit ?? 25)
      .skip(query.offset ?? 0);

    if (!query.includeRevoked) qb.andWhere('a.revokedAt IS NULL');
    if (query.userId)
      qb.andWhere('a.userId = :userId', { userId: query.userId });
    if (query.role) qb.andWhere('a.role = :role', { role: query.role });

    const [items, total] = await qb.getManyAndCount();

    return pageOf(items, total, query);
  }

  async grant(dto: GrantFinanceRoleDto, actor: FinanceActor) {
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
          }),
        );

        await this.audit.record(manager, {
          actorUserId: actor.access.userId,
          action: 'FINANCE_ROLE_GRANTED',
          entityType: 'FINANCE_ROLE_ASSIGNMENT',
          entityId: assignment.id,
          unitId: assignment.unitId,
          correlationId: actor.correlationId,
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
      const assignment = await repository.findOne({
        where: { id, revokedAt: IsNull() },
        lock: { mode: 'pessimistic_write' },
      });

      if (!assignment) {
        throw financeErrors.notFound('Active role assignment');
      }

      assignment.revokedAt = new Date();
      assignment.revokedById = actor.access.userId;

      const saved = await repository.save(assignment);

      await this.audit.record(manager, {
        actorUserId: actor.access.userId,
        action: 'FINANCE_ROLE_REVOKED',
        entityType: 'FINANCE_ROLE_ASSIGNMENT',
        entityId: saved.id,
        unitId: saved.unitId,
        correlationId: actor.correlationId,
        reason: dto.reason ?? null,
        before: {
          userId: saved.userId,
          role: saved.role,
          unitId: saved.unitId,
        },
      });

      return saved;
    });
  }
}
