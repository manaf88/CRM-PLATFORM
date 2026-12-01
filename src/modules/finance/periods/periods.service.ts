import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  EntityManager,
  LessThanOrEqual,
  MoreThanOrEqual,
  Repository,
} from 'typeorm';

import { FinanceAuditService } from '../audit/finance-audit.service';
import { FinanceActor } from '../common/finance-actor';
import { DEFAULT_FINANCE_TIMEZONE, monthBounds } from '../common/finance-dates';
import { financeErrors, isUniqueViolation } from '../common/finance-errors';
import { pageOf } from '../common/pagination';
import {
  CreateFinancialPeriodDto,
  FindPeriodsQueryDto,
} from '../dto/finance.dto';
import { FinancialPeriod } from '../entities/financial-period.entity';
import { FinanceErrorCode } from '../enums/finance-error-code.enum';
import { FinancialPeriodStatus } from '../enums/finance-status.enum';

/**
 * Monthly periods (FIN-BE-010) and the one guard every financial write will
 * call inside its transaction: `assertOpen`.
 */
@Injectable()
export class PeriodsService {
  constructor(
    @InjectRepository(FinancialPeriod)
    private readonly periodsRepository: Repository<FinancialPeriod>,
    private readonly dataSource: DataSource,
    private readonly audit: FinanceAuditService,
  ) {}

  async findAll(query: FindPeriodsQueryDto) {
    const where: Record<string, unknown> = {};

    if (query.year) where.year = query.year;
    if (query.status) where.status = query.status;

    const [items, total] = await this.periodsRepository.findAndCount({
      where,
      order: { year: 'DESC', month: 'DESC' },
      take: query.limit ?? 25,
      skip: query.offset ?? 0,
    });

    // Closing and reopening come in a later sprint; nothing is offered yet.
    return pageOf(
      items.map((period) => ({ ...period, allowedActions: [] as string[] })),
      total,
      query,
    );
  }

  async create(dto: CreateFinancialPeriodDto, actor: FinanceActor) {
    const { startDate, endDate } = monthBounds(dto.year, dto.month);

    try {
      return await this.dataSource.transaction(async (manager) => {
        const repository = manager.getRepository(FinancialPeriod);
        const period = await repository.save(
          repository.create({
            year: dto.year,
            month: dto.month,
            startDate,
            endDate,
            timezone: DEFAULT_FINANCE_TIMEZONE,
            status: FinancialPeriodStatus.OPEN,
            createdById: actor.access.userId,
          }),
        );

        await this.audit.record(manager, {
          actorUserId: actor.access.userId,
          action: 'PERIOD_CREATED',
          entityType: 'FINANCIAL_PERIOD',
          entityId: period.id,
          correlationId: actor.correlationId,
          after: {
            year: period.year,
            month: period.month,
            startDate,
            endDate,
            timezone: period.timezone,
            status: period.status,
          },
        });

        return { ...period, allowedActions: [] as string[] };
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw financeErrors.conflict(
          FinanceErrorCode.PERIOD_EXISTS,
          `The period ${dto.year}-${String(dto.month).padStart(2, '0')} already exists`,
        );
      }

      throw error;
    }
  }

  /**
   * Refuses a write dated `date` (YYYY-MM-DD) unless its month exists and is
   * OPEN. Locks the period row for the rest of the transaction, so a month
   * cannot be closed while a payment into it is being written: whichever
   * comes second waits, then sees the other's result.
   */
  async assertOpen(
    manager: EntityManager,
    date: string,
  ): Promise<FinancialPeriod> {
    const period = await manager.getRepository(FinancialPeriod).findOne({
      where: {
        startDate: LessThanOrEqual(date),
        endDate: MoreThanOrEqual(date),
      },
      lock: { mode: 'pessimistic_read' },
    });

    if (!period || period.status !== FinancialPeriodStatus.OPEN) {
      throw financeErrors.conflict(
        FinanceErrorCode.PERIOD_NOT_OPEN,
        period
          ? `The period ${period.year}-${String(period.month).padStart(2, '0')} is ${period.status}`
          : `There is no financial period for ${date}`,
        { date, periodId: period?.id ?? null, status: period?.status ?? null },
      );
    }

    return period;
  }
}
