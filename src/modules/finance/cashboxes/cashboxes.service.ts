import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';

import { ALL_UNITS } from '../access/finance-access.service';
import { FinanceAuditService } from '../audit/finance-audit.service';
import { FinanceActor } from '../common/finance-actor';
import {
  assertVersion,
  financeErrors,
  isUniqueViolation,
} from '../common/finance-errors';
import {
  isMoneyString,
  moneyForCurrency,
  normalizeMoney,
} from '../common/money';
import { pageOf } from '../common/pagination';
import {
  CashboxActionDto,
  CashboxStatusChangeDto,
  CreateCashboxDto,
  FindCashboxesQueryDto,
  UpdateCashboxDto,
} from '../dto/finance.dto';
import { Cashbox } from '../entities/cashbox.entity';
import { Currency } from '../entities/currency.entity';
import { FinancialUnit } from '../entities/financial-unit.entity';
import { FinanceAction } from '../enums/finance-action.enum';
import { FinanceErrorCode } from '../enums/finance-error-code.enum';
import {
  CashboxOpeningStatus,
  CashboxStatus,
} from '../enums/finance-status.enum';

/**
 * A cashbox as the API returns it: amounts at the currency's own scale.
 * `openingAmount` and `openingNote` are null, with `openingWithheld: true`,
 * for a caller who neither proposes, approves nor manages cashboxes in that
 * unit (CQ-40) — withheld, never zero.
 */
export type CashboxView = Omit<Cashbox, 'openingAmount' | 'openingNote'> & {
  openingAmount: string | null;
  openingNote: string | null;
  openingWithheld: boolean;
  /** Approved and active: the only state later money operations accept. */
  operational: boolean;
  allowedActions: string[];
};

/**
 * Cashboxes (FIN-BE-006). Every read and write is limited to the units the
 * caller's role covers; a cashbox outside them answers 404, as if it did not
 * exist.
 */
@Injectable()
export class CashboxesService {
  constructor(
    @InjectRepository(Cashbox)
    private readonly cashboxesRepository: Repository<Cashbox>,
    private readonly dataSource: DataSource,
    private readonly audit: FinanceAuditService,
  ) {}

  async findAll(query: FindCashboxesQueryDto, actor: FinanceActor) {
    const scope = actor.access.unitsFor(FinanceAction.VIEW_CASHBOXES);

    const qb = this.cashboxesRepository
      .createQueryBuilder('cashbox')
      .leftJoinAndSelect('cashbox.unit', 'unit')
      .leftJoinAndSelect('cashbox.currency', 'currency')
      .orderBy('unit.name', 'ASC')
      .addOrderBy('cashbox.currencyCode', 'ASC')
      .take(query.limit ?? 25)
      .skip(query.offset ?? 0);

    if (scope !== ALL_UNITS) {
      qb.andWhere('cashbox.unitId IN (:...units)', { units: scope });
    }

    // Proposals waiting for approval are listed with the active ones.
    if (!query.includeInactive) {
      qb.andWhere('cashbox.status <> :inactive', {
        inactive: CashboxStatus.INACTIVE,
      });
    }

    if (query.unitId) {
      qb.andWhere('cashbox.unitId = :unitId', { unitId: query.unitId });
    }

    if (query.currencyCode) {
      qb.andWhere('cashbox.currencyCode = :currencyCode', {
        currencyCode: query.currencyCode,
      });
    }

    const [items, total] = await qb.getManyAndCount();

    return pageOf(
      items.map((cashbox) => this.view(cashbox, actor)),
      total,
      query,
    );
  }

  async findOne(id: string, actor: FinanceActor): Promise<CashboxView> {
    const cashbox = await this.cashboxesRepository.findOne({
      where: { id },
      relations: { unit: true, currency: true },
    });

    if (
      !cashbox ||
      !actor.access.canInUnit(FinanceAction.VIEW_CASHBOXES, cashbox.unitId)
    ) {
      throw financeErrors.notFound('Cashbox');
    }

    return this.view(cashbox, actor);
  }

  async create(dto: CreateCashboxDto, actor: FinanceActor) {
    this.assertInScope(actor, FinanceAction.MANAGE_CASHBOXES, dto.unitId);

    try {
      const id = await this.dataSource.transaction(async (manager) => {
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

        const currency = await this.requireCurrency(manager, dto.currencyCode);
        const openingAmount = this.amount(dto.openingAmount, currency);

        const repository = manager.getRepository(Cashbox);
        const cashbox = await repository.save(
          repository.create({
            unitId: unit.id,
            currencyCode: currency.code,
            name: dto.name,
            // OD-11: not operational until an independent FM or GM approves.
            status: CashboxStatus.PENDING_APPROVAL,
            openingAmount,
            openingEffectiveDate: dto.openingEffectiveDate,
            openingNote: dto.openingNote || null,
            openingStatus: CashboxOpeningStatus.PENDING_APPROVAL,
            openingProposedById: actor.access.userId,
            createdById: actor.access.userId,
          }),
        );

        await this.audit.record(manager, {
          actorUserId: actor.access.userId,
          action: 'CASHBOX_CREATED',
          entityType: 'CASHBOX',
          entityId: cashbox.id,
          unitId: cashbox.unitId,
          correlationId: actor.correlationId,
          after: this.snapshot(cashbox),
        });

        return cashbox.id;
      });

      return this.findOne(id, actor);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw this.duplicateActive(dto.currencyCode);
      }

      throw error;
    }
  }

  async update(id: string, dto: UpdateCashboxDto, actor: FinanceActor) {
    await this.dataSource.transaction(async (manager) => {
      const cashbox = await this.lock(
        manager,
        id,
        actor,
        FinanceAction.MANAGE_CASHBOXES,
      );

      assertVersion(cashbox, dto.version);
      const before = this.snapshot(cashbox);

      const touchesOpening =
        dto.openingAmount !== undefined ||
        dto.openingEffectiveDate !== undefined ||
        dto.openingNote !== undefined;

      if (touchesOpening && cashbox.status === CashboxStatus.INACTIVE) {
        throw financeErrors.conflict(
          FinanceErrorCode.INVALID_STATE,
          'This cashbox is inactive; its opening balance can no longer change.',
        );
      }

      if (
        touchesOpening &&
        cashbox.openingStatus === CashboxOpeningStatus.APPROVED
      ) {
        throw financeErrors.conflict(
          FinanceErrorCode.OPENING_ALREADY_APPROVED,
          'The opening balance is approved and can no longer change. Record a correction instead.',
        );
      }

      if (dto.name !== undefined) cashbox.name = dto.name;

      if (dto.openingAmount !== undefined) {
        const currency = await this.requireCurrency(
          manager,
          cashbox.currencyCode,
          false,
        );
        cashbox.openingAmount = this.amount(dto.openingAmount, currency);
      }

      if (dto.openingEffectiveDate !== undefined) {
        cashbox.openingEffectiveDate = dto.openingEffectiveDate;
      }

      if (dto.openingNote !== undefined) {
        cashbox.openingNote = dto.openingNote || null;
      }

      // Whoever last set the opening figures is the one who cannot approve them.
      if (touchesOpening) {
        cashbox.openingProposedById = actor.access.userId;
      }

      const saved = await manager.getRepository(Cashbox).save(cashbox);

      await this.audit.record(manager, {
        actorUserId: actor.access.userId,
        action: touchesOpening ? 'CASHBOX_OPENING_PROPOSED' : 'CASHBOX_UPDATED',
        entityType: 'CASHBOX',
        entityId: saved.id,
        unitId: saved.unitId,
        correlationId: actor.correlationId,
        before,
        after: this.snapshot(saved),
      });
    });

    return this.findOne(id, actor);
  }

  /**
   * OD-11: one independent FM or GM approves a proposed cashbox and its
   * opening balance together, and the same transaction activates it. The
   * proposer — whatever other roles they hold — cannot. From then on the
   * opening is fixed.
   *
   * A cashbox created ACTIVE before OD-11 with its opening still pending is
   * approved the same way and stays ACTIVE.
   */
  async approveOpening(id: string, dto: CashboxActionDto, actor: FinanceActor) {
    try {
      await this.dataSource.transaction(async (manager) => {
        const cashbox = await this.lock(
          manager,
          id,
          actor,
          FinanceAction.APPROVE_CASHBOX_OPENING,
        );

        assertVersion(cashbox, dto.version);

        if (cashbox.openingStatus === CashboxOpeningStatus.APPROVED) {
          throw financeErrors.conflict(
            FinanceErrorCode.OPENING_ALREADY_APPROVED,
            'The opening balance is already approved',
          );
        }

        if (cashbox.status === CashboxStatus.INACTIVE) {
          throw financeErrors.conflict(
            FinanceErrorCode.INVALID_STATE,
            'This proposal was withdrawn. Propose a new cashbox instead.',
          );
        }

        if (
          cashbox.openingProposedById === actor.access.userId ||
          cashbox.createdById === actor.access.userId
        ) {
          throw financeErrors.forbidden(
            'You proposed this cashbox; somebody else has to approve it',
            { code: FinanceErrorCode.SELF_APPROVAL },
          );
        }

        await this.assertUnitAndCurrencyActive(manager, cashbox);

        const before = this.snapshot(cashbox);
        const activating = cashbox.status === CashboxStatus.PENDING_APPROVAL;

        cashbox.openingStatus = CashboxOpeningStatus.APPROVED;
        cashbox.openingApprovedById = actor.access.userId;
        cashbox.openingApprovedAt = new Date();
        cashbox.status = CashboxStatus.ACTIVE;

        const saved = await manager.getRepository(Cashbox).save(cashbox);

        await this.audit.record(manager, {
          actorUserId: actor.access.userId,
          action: activating
            ? 'CASHBOX_APPROVED_AND_ACTIVATED'
            : 'CASHBOX_OPENING_APPROVED',
          entityType: 'CASHBOX',
          entityId: saved.id,
          unitId: saved.unitId,
          correlationId: actor.correlationId,
          reason: dto.reason ?? null,
          before,
          after: this.snapshot(saved),
        });
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw this.duplicateActive();
      }

      throw error;
    }

    return this.findOne(id, actor);
  }

  /**
   * OD-11: status changes by an FM or GM, with a reason.
   *
   * - A proposal never approved can be withdrawn (deactivate): it has never
   *   been operational, so nothing can be owed through it.
   * - An approved cashbox may be deactivated or reactivated only after the
   *   obligation checks — balance, money in transit, open payments,
   *   reconciliation. Those need the financial operations of Sprint 03
   *   (FIN-BE-026 and related); until then the change is refused with
   *   LIFECYCLE_CHECKS_UNAVAILABLE rather than run on missing data.
   * - A proposal is activated by approve-opening, never here.
   */
  async changeStatus(
    id: string,
    active: boolean,
    dto: CashboxStatusChangeDto,
    actor: FinanceActor,
  ) {
    await this.dataSource.transaction(async (manager) => {
      const cashbox = await this.lock(
        manager,
        id,
        actor,
        FinanceAction.CHANGE_CASHBOX_STATUS,
      );

      assertVersion(cashbox, dto.version);

      const approved = cashbox.openingStatus === CashboxOpeningStatus.APPROVED;

      if (active) {
        if (cashbox.status === CashboxStatus.ACTIVE) {
          return;
        }

        if (!approved) {
          throw financeErrors.conflict(
            FinanceErrorCode.OPENING_NOT_APPROVED,
            'This cashbox was never approved. A proposal is activated by approving its opening balance.',
          );
        }

        throw this.lifecycleChecksUnavailable('reactivated');
      }

      if (cashbox.status === CashboxStatus.INACTIVE) {
        return;
      }

      if (approved) {
        throw this.lifecycleChecksUnavailable('deactivated');
      }

      const before = this.snapshot(cashbox);
      cashbox.status = CashboxStatus.INACTIVE;
      const saved = await manager.getRepository(Cashbox).save(cashbox);

      await this.audit.record(manager, {
        actorUserId: actor.access.userId,
        action: 'CASHBOX_PROPOSAL_WITHDRAWN',
        entityType: 'CASHBOX',
        entityId: saved.id,
        unitId: saved.unitId,
        correlationId: actor.correlationId,
        reason: dto.reason,
        before,
        after: this.snapshot(saved),
      });
    });

    return this.findOne(id, actor);
  }

  // --------------------------------------------------------------- helpers

  private async lock(
    manager: EntityManager,
    id: string,
    actor: FinanceActor,
    action: FinanceAction,
  ): Promise<Cashbox> {
    const cashbox = await manager.getRepository(Cashbox).findOne({
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });

    if (
      !cashbox ||
      !actor.access.canInUnit(FinanceAction.VIEW_CASHBOXES, cashbox.unitId)
    ) {
      throw financeErrors.notFound('Cashbox');
    }

    this.assertInScope(actor, action, cashbox.unitId);

    return cashbox;
  }

  private assertInScope(
    actor: FinanceActor,
    action: FinanceAction,
    unitId: string,
  ): void {
    if (!actor.access.canInUnit(action, unitId)) {
      throw financeErrors.forbidden(
        'This financial unit is outside your finance role',
        { code: FinanceErrorCode.OUT_OF_SCOPE, action, unitId },
      );
    }
  }

  private async requireCurrency(
    manager: EntityManager,
    code: string,
    mustBeActive = true,
  ): Promise<Currency> {
    const currency = await manager
      .getRepository(Currency)
      .findOne({ where: { code } });

    if (!currency || (mustBeActive && !currency.active)) {
      throw financeErrors.invalid(
        FinanceErrorCode.INVALID_CURRENCY,
        `Unknown or inactive currency: ${code}`,
        { currencyCode: code },
      );
    }

    return currency;
  }

  /** Validates and normalises an amount for the currency. No negatives yet. */
  private amount(value: string, currency: Currency): string {
    if (!isMoneyString(value, currency.decimalScale)) {
      throw financeErrors.invalid(
        FinanceErrorCode.INVALID_AMOUNT,
        `Amount must be a non-negative decimal with at most ${currency.decimalScale} decimals, sent as a string`,
        { currencyCode: currency.code, decimalScale: currency.decimalScale },
      );
    }

    return normalizeMoney(value, currency.decimalScale);
  }

  private duplicateActive(currencyCode?: string) {
    return financeErrors.conflict(
      FinanceErrorCode.DUPLICATE_ACTIVE_CASHBOX,
      `This unit already has an active or proposed cashbox${currencyCode ? ` in ${currencyCode}` : ' in that currency'}`,
    );
  }

  private lifecycleChecksUnavailable(what: string) {
    return financeErrors.conflict(
      FinanceErrorCode.LIFECYCLE_CHECKS_UNAVAILABLE,
      `An approved cashbox can be ${what} only after its obligations are checked (balance, money in transit, open payments). Those checks arrive with the financial operations of Sprint 03.`,
    );
  }

  private async assertUnitAndCurrencyActive(
    manager: EntityManager,
    cashbox: Cashbox,
  ): Promise<void> {
    const currency = await manager
      .getRepository(Currency)
      .findOne({ where: { code: cashbox.currencyCode } });
    const unit = await manager
      .getRepository(FinancialUnit)
      .findOne({ where: { id: cashbox.unitId } });

    if (!currency?.active || !unit?.active) {
      throw financeErrors.invalid(
        FinanceErrorCode.IN_USE,
        'Its unit or currency is inactive; reactivate that first',
      );
    }
  }

  private view(cashbox: Cashbox, actor: FinanceActor): CashboxView {
    const scale = cashbox.currency?.decimalScale ?? 6;
    const unitId = cashbox.unitId;
    const can = (action: FinanceAction) =>
      actor.access.canInUnit(action, unitId);
    const allowedActions: string[] = [];
    const approved = cashbox.openingStatus === CashboxOpeningStatus.APPROVED;
    const live = cashbox.status !== CashboxStatus.INACTIVE;

    if (can(FinanceAction.MANAGE_CASHBOXES)) {
      allowedActions.push('UPDATE');
    }

    if (
      !approved &&
      live &&
      can(FinanceAction.APPROVE_CASHBOX_OPENING) &&
      cashbox.openingProposedById !== actor.access.userId &&
      cashbox.createdById !== actor.access.userId
    ) {
      allowedActions.push('APPROVE_OPENING');
    }

    // Deactivate/reactivate of an approved box waits for the obligation
    // checks (Sprint 03), so they are not offered yet.
    if (!approved && live && can(FinanceAction.CHANGE_CASHBOX_STATUS)) {
      allowedActions.push('WITHDRAW');
    }

    // CQ-40 (provisional until OD-15 is confirmed): the opening figures go
    // to those who propose, approve or manage cashboxes in this unit.
    const seesOpening =
      can(FinanceAction.MANAGE_CASHBOXES) ||
      can(FinanceAction.APPROVE_CASHBOX_OPENING) ||
      can(FinanceAction.CHANGE_CASHBOX_STATUS);

    return {
      ...cashbox,
      openingAmount: seesOpening
        ? moneyForCurrency(cashbox.openingAmount, scale)
        : null,
      openingNote: seesOpening ? cashbox.openingNote : null,
      openingWithheld: !seesOpening,
      operational: cashbox.status === CashboxStatus.ACTIVE && approved,
      allowedActions,
    };
  }

  private snapshot(cashbox: Cashbox) {
    return {
      unitId: cashbox.unitId,
      currencyCode: cashbox.currencyCode,
      name: cashbox.name,
      status: cashbox.status,
      openingAmount: cashbox.openingAmount,
      openingEffectiveDate: cashbox.openingEffectiveDate,
      openingStatus: cashbox.openingStatus,
      openingProposedById: cashbox.openingProposedById,
      openingApprovedById: cashbox.openingApprovedById,
    };
  }
}
