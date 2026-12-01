import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';

import { FinanceAuditService } from '../audit/finance-audit.service';
import { FinanceActor } from '../common/finance-actor';
import { isValidTimezone } from '../common/finance-dates';
import {
  assertVersion,
  financeErrors,
  isUniqueViolation,
} from '../common/finance-errors';
import { pageOf } from '../common/pagination';
import {
  CreateCurrencyDto,
  CreateFinancialUnitDto,
  DictionaryQueryDto,
  UpdateCurrencyDto,
  UpdateFinancialUnitDto,
} from '../dto/finance.dto';
import { Cashbox } from '../entities/cashbox.entity';
import { Currency } from '../entities/currency.entity';
import { FinanceRoleAssignment } from '../entities/finance-role-assignment.entity';
import { FinancialUnit } from '../entities/financial-unit.entity';
import { FinanceErrorCode } from '../enums/finance-error-code.enum';
import { CashboxStatus } from '../enums/finance-status.enum';

/** Financial units (FIN-BE-004) and currencies (FIN-BE-005). */
@Injectable()
export class FinanceSettingsService {
  constructor(
    @InjectRepository(FinancialUnit)
    private readonly unitsRepository: Repository<FinancialUnit>,
    @InjectRepository(Currency)
    private readonly currenciesRepository: Repository<Currency>,
    private readonly dataSource: DataSource,
    private readonly audit: FinanceAuditService,
  ) {}

  // ---------------------------------------------------------------- units

  async findUnits(query: DictionaryQueryDto) {
    const [items, total] = await this.unitsRepository.findAndCount({
      where: query.includeInactive ? {} : { active: true },
      order: { name: 'ASC' },
      take: query.limit ?? 25,
      skip: query.offset ?? 0,
    });

    return pageOf(items, total, query);
  }

  async findUnit(id: string): Promise<FinancialUnit> {
    const unit = await this.unitsRepository.findOne({ where: { id } });

    if (!unit) {
      throw financeErrors.notFound('Financial unit');
    }

    return unit;
  }

  async createUnit(dto: CreateFinancialUnitDto, actor: FinanceActor) {
    this.assertTimezone(dto.timezone);

    try {
      return await this.dataSource.transaction(async (manager) => {
        const repository = manager.getRepository(FinancialUnit);
        const unit = await repository.save(
          repository.create({
            code: dto.code,
            name: dto.name,
            timezone: dto.timezone ?? null,
            active: true,
          }),
        );

        await this.audit.record(manager, {
          actorUserId: actor.access.userId,
          action: 'UNIT_CREATED',
          entityType: 'FINANCIAL_UNIT',
          entityId: unit.id,
          unitId: unit.id,
          correlationId: actor.correlationId,
          after: this.unitSnapshot(unit),
        });

        return unit;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw financeErrors.conflict(
          FinanceErrorCode.DUPLICATE_CODE,
          `A unit with code ${dto.code} already exists`,
        );
      }

      throw error;
    }
  }

  async updateUnit(
    id: string,
    dto: UpdateFinancialUnitDto,
    actor: FinanceActor,
  ) {
    if (dto.timezone) {
      this.assertTimezone(dto.timezone);
    }

    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(FinancialUnit);
      const unit = await repository.findOne({
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });

      if (!unit) {
        throw financeErrors.notFound('Financial unit');
      }

      assertVersion(unit, dto.version);
      const before = this.unitSnapshot(unit);

      if (dto.active === false && unit.active) {
        // A unit with a cashbox still open, or people still assigned to it,
        // is in use: those go first.
        const openCashboxes = await manager
          .getRepository(Cashbox)
          .count({ where: { unitId: id, status: CashboxStatus.ACTIVE } });
        const holders = await manager
          .getRepository(FinanceRoleAssignment)
          .createQueryBuilder('a')
          .where('a.unitId = :id', { id })
          .andWhere('a.revokedAt IS NULL')
          .getCount();

        if (openCashboxes > 0 || holders > 0) {
          throw financeErrors.conflict(
            FinanceErrorCode.IN_USE,
            'Deactivate this unit’s cashboxes and revoke its finance roles first',
            { activeCashboxes: openCashboxes, activeRoleAssignments: holders },
          );
        }
      }

      if (dto.name !== undefined) unit.name = dto.name;
      if (dto.timezone !== undefined) unit.timezone = dto.timezone || null;
      if (dto.active !== undefined) unit.active = dto.active;

      const saved = await repository.save(unit);

      await this.audit.record(manager, {
        actorUserId: actor.access.userId,
        action: 'UNIT_UPDATED',
        entityType: 'FINANCIAL_UNIT',
        entityId: saved.id,
        unitId: saved.id,
        correlationId: actor.correlationId,
        before,
        after: this.unitSnapshot(saved),
      });

      return saved;
    });
  }

  // ----------------------------------------------------------- currencies

  async findCurrencies(query: DictionaryQueryDto) {
    const [items, total] = await this.currenciesRepository.findAndCount({
      where: query.includeInactive ? {} : { active: true },
      order: { code: 'ASC' },
      take: query.limit ?? 25,
      skip: query.offset ?? 0,
    });

    return pageOf(items, total, query);
  }

  /** An active currency, or 422 INVALID_CURRENCY — used by every money write. */
  async requireActiveCurrency(code: string): Promise<Currency> {
    const currency = await this.currenciesRepository.findOne({
      where: { code: code.toUpperCase() },
    });

    if (!currency || !currency.active) {
      throw financeErrors.invalid(
        FinanceErrorCode.INVALID_CURRENCY,
        `Unknown or inactive currency: ${code}`,
        { currencyCode: code },
      );
    }

    return currency;
  }

  async createCurrency(dto: CreateCurrencyDto, actor: FinanceActor) {
    try {
      return await this.dataSource.transaction(async (manager) => {
        const repository = manager.getRepository(Currency);

        if (await repository.findOne({ where: { code: dto.code } })) {
          throw financeErrors.conflict(
            FinanceErrorCode.DUPLICATE_CODE,
            `Currency ${dto.code} already exists`,
          );
        }

        const currency = await repository.save(
          repository.create({
            code: dto.code,
            name: dto.name,
            decimalScale: dto.decimalScale,
            active: true,
          }),
        );

        await this.audit.record(manager, {
          actorUserId: actor.access.userId,
          action: 'CURRENCY_CREATED',
          entityType: 'CURRENCY',
          entityId: currency.code,
          correlationId: actor.correlationId,
          after: this.currencySnapshot(currency),
        });

        return currency;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw financeErrors.conflict(
          FinanceErrorCode.DUPLICATE_CODE,
          `Currency ${dto.code} already exists`,
        );
      }

      throw error;
    }
  }

  async updateCurrency(
    code: string,
    dto: UpdateCurrencyDto,
    actor: FinanceActor,
  ) {
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(Currency);
      const currency = await repository.findOne({
        where: { code: code.toUpperCase() },
        lock: { mode: 'pessimistic_write' },
      });

      if (!currency) {
        throw financeErrors.notFound('Currency');
      }

      assertVersion(currency, dto.version);
      const before = this.currencySnapshot(currency);

      const cashboxes = await manager
        .getRepository(Cashbox)
        .count({ where: { currencyCode: currency.code } });

      if (
        dto.decimalScale !== undefined &&
        dto.decimalScale !== currency.decimalScale &&
        cashboxes > 0
      ) {
        throw financeErrors.conflict(
          FinanceErrorCode.IN_USE,
          'The decimal scale cannot change once a cashbox uses this currency',
          { cashboxes },
        );
      }

      if (dto.active === false && currency.active) {
        const active = await manager.getRepository(Cashbox).count({
          where: { currencyCode: currency.code, status: CashboxStatus.ACTIVE },
        });

        if (active > 0) {
          throw financeErrors.conflict(
            FinanceErrorCode.IN_USE,
            'Deactivate the cashboxes in this currency first',
            { activeCashboxes: active },
          );
        }
      }

      if (dto.name !== undefined) currency.name = dto.name;
      if (dto.decimalScale !== undefined)
        currency.decimalScale = dto.decimalScale;
      if (dto.active !== undefined) currency.active = dto.active;

      const saved = await repository.save(currency);

      await this.audit.record(manager, {
        actorUserId: actor.access.userId,
        action: 'CURRENCY_UPDATED',
        entityType: 'CURRENCY',
        entityId: saved.code,
        correlationId: actor.correlationId,
        before,
        after: this.currencySnapshot(saved),
      });

      return saved;
    });
  }

  private assertTimezone(zone: string | undefined | null): void {
    if (zone && !isValidTimezone(zone)) {
      throw financeErrors.invalid(
        FinanceErrorCode.INVALID_TIMEZONE,
        `Unknown timezone: ${zone}`,
      );
    }
  }

  private unitSnapshot(unit: FinancialUnit) {
    return {
      code: unit.code,
      name: unit.name,
      timezone: unit.timezone,
      active: unit.active,
    };
  }

  private currencySnapshot(currency: Currency) {
    return {
      code: currency.code,
      name: currency.name,
      decimalScale: currency.decimalScale,
      active: currency.active,
    };
  }
}
