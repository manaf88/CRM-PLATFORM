import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';

import { User } from '../../users/entities/user.entity';

import { FinanceAccess } from '../access/finance-access.service';
import { FinanceAction } from '../enums/finance-action.enum';
import { FinanceAuditLog } from '../entities/finance-audit-log.entity';
import { FinanceAuditQueryDto } from '../dto/finance-audit-query.dto';
import { pageOf } from '../common/pagination';

export type AuditEntry = {
  actorUserId: string | null;
  action: string;
  entityType: string;
  entityId: string;
  unitId?: string | null;
  correlationId: string;
  reason?: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  sensitive?: boolean;
  source?: 'api' | 'import' | 'system';
};

@Injectable()
export class FinanceAuditService {
  constructor(
    @InjectRepository(FinanceAuditLog)
    private readonly auditRepository: Repository<FinanceAuditLog>,
  ) {}

  /**
   * Always called with the transaction's manager: the entry is written with
   * the change, or neither is.
   */
  async record(manager: EntityManager, entry: AuditEntry): Promise<void> {
    const repository = manager.getRepository(FinanceAuditLog);

    // save, not update: the trigger refuses UPDATE, and an insert is all
    // this table ever takes.
    await repository.save(
      repository.create({
        actorUserId: entry.actorUserId,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId,
        unitId: entry.unitId ?? null,
        correlationId: entry.correlationId,
        reason: entry.reason ?? null,
        before: entry.before ?? null,
        after: entry.after ?? null,
        sensitive: entry.sensitive ?? false,
        source: entry.source ?? 'api',
      }),
    );
  }

  /**
   * The history, newest first. Sensitive (payroll) entries only reach people
   * allowed to see individual payroll; for everybody else they are not there
   * at all — not hidden, not counted.
   */
  async find(query: FinanceAuditQueryDto, access: FinanceAccess) {
    const limit = query.limit ?? 25;
    const offset = query.offset ?? 0;

    const qb = this.auditRepository
      .createQueryBuilder('log')
      .orderBy('log.occurredAt', 'DESC')
      .addOrderBy('log.id', 'DESC')
      .take(limit)
      .skip(offset);

    if (!access.can(FinanceAction.VIEW_PAYROLL_SENSITIVE)) {
      qb.andWhere('log.sensitive = false');
    }

    if (query.entityType) {
      qb.andWhere('log.entityType = :entityType', {
        entityType: query.entityType,
      });
    }

    if (query.entityId) {
      qb.andWhere('log.entityId = :entityId', { entityId: query.entityId });
    }

    if (query.actorUserId) {
      qb.andWhere('log.actorUserId = :actorUserId', {
        actorUserId: query.actorUserId,
      });
    }

    if (query.correlationId) {
      qb.andWhere('log.correlationId = :correlationId', {
        correlationId: query.correlationId,
      });
    }

    if (query.from) {
      qb.andWhere('log.occurredAt >= :from', { from: query.from });
    }

    if (query.to) {
      qb.andWhere('log.occurredAt < :to', { to: query.to });
    }

    const [items, total] = await qb.getManyAndCount();

    // CQ-41: who acted, by name — one query for the page, not one per row.
    const actorIds = [
      ...new Set(
        items
          .map((item) => item.actorUserId)
          .filter((id): id is string => !!id),
      ),
    ];
    const actors = actorIds.length
      ? await this.auditRepository.manager.getRepository(User).find({
          where: { id: In(actorIds) },
          select: { id: true, fullName: true },
        })
      : [];
    const names = new Map(actors.map((user) => [user.id, user.fullName]));

    return pageOf(
      items.map((item) => ({
        ...item,
        actor: item.actorUserId
          ? {
              id: item.actorUserId,
              fullName: names.get(item.actorUserId) ?? null,
            }
          : null,
      })),
      total,
      query,
    );
  }
}
