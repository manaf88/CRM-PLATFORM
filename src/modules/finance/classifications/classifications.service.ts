import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';

import { FinanceAuditService } from '../audit/finance-audit.service';
import { FinanceActor } from '../common/finance-actor';
import {
  assertVersion,
  financeErrors,
  isUniqueViolation,
} from '../common/finance-errors';
import { pageOf } from '../common/pagination';
import {
  CreateBudgetLineDto,
  CreateExpenseCategoryDto,
  DictionaryQueryDto,
  SetCategoryBudgetLineDto,
  UpdateBudgetLineDto,
  UpdateExpenseCategoryDto,
} from '../dto/finance.dto';
import { BudgetLine } from '../entities/budget-line.entity';
import { CategoryBudgetLineMapping } from '../entities/category-budget-line-mapping.entity';
import { ExpenseCategory } from '../entities/expense-category.entity';
import { FinanceErrorCode } from '../enums/finance-error-code.enum';

/**
 * Expense categories (FIN-BE-007), budget lines and the mapping between them
 * (FIN-BE-008). Nothing here is ever deleted; budget lines classify and never
 * limit spending.
 */
@Injectable()
export class ClassificationsService {
  constructor(
    @InjectRepository(ExpenseCategory)
    private readonly categoriesRepository: Repository<ExpenseCategory>,
    @InjectRepository(BudgetLine)
    private readonly budgetLinesRepository: Repository<BudgetLine>,
    @InjectRepository(CategoryBudgetLineMapping)
    private readonly mappingsRepository: Repository<CategoryBudgetLineMapping>,
    private readonly dataSource: DataSource,
    private readonly audit: FinanceAuditService,
  ) {}

  // ------------------------------------------------------------ categories

  async findCategories(query: DictionaryQueryDto) {
    const [items, total] = await this.categoriesRepository.findAndCount({
      where: query.includeInactive ? {} : { active: true },
      order: { label: 'ASC' },
      take: query.limit ?? 25,
      skip: query.offset ?? 0,
    });

    return pageOf(items, total, query);
  }

  async createCategory(dto: CreateExpenseCategoryDto, actor: FinanceActor) {
    return this.insertUnique(
      dto.code,
      'An expense category',
      async (manager) => {
        const repository = manager.getRepository(ExpenseCategory);
        const category = await repository.save(
          repository.create({
            code: dto.code,
            label: dto.label,
            aliases: this.cleanAliases(dto.aliases),
            active: true,
          }),
        );

        await this.audit.record(manager, {
          actorUserId: actor.access.userId,
          action: 'EXPENSE_CATEGORY_CREATED',
          entityType: 'EXPENSE_CATEGORY',
          entityId: category.id,
          correlationId: actor.correlationId,
          after: this.categorySnapshot(category),
        });

        return category;
      },
    );
  }

  async updateCategory(
    id: string,
    dto: UpdateExpenseCategoryDto,
    actor: FinanceActor,
  ) {
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(ExpenseCategory);
      const category = await repository.findOne({
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });

      if (!category) {
        throw financeErrors.notFound('Expense category');
      }

      assertVersion(category, dto.version);
      const before = this.categorySnapshot(category);

      if (dto.label !== undefined) category.label = dto.label;
      if (dto.aliases !== undefined)
        category.aliases = this.cleanAliases(dto.aliases);
      if (dto.active !== undefined) category.active = dto.active;

      const saved = await repository.save(category);

      await this.audit.record(manager, {
        actorUserId: actor.access.userId,
        action: 'EXPENSE_CATEGORY_UPDATED',
        entityType: 'EXPENSE_CATEGORY',
        entityId: saved.id,
        correlationId: actor.correlationId,
        before,
        after: this.categorySnapshot(saved),
      });

      return saved;
    });
  }

  // ---------------------------------------------------------- budget lines

  async findBudgetLines(query: DictionaryQueryDto) {
    const [items, total] = await this.budgetLinesRepository.findAndCount({
      where: query.includeInactive ? {} : { active: true },
      order: { label: 'ASC' },
      take: query.limit ?? 25,
      skip: query.offset ?? 0,
    });

    return pageOf(items, total, query);
  }

  async createBudgetLine(dto: CreateBudgetLineDto, actor: FinanceActor) {
    return this.insertUnique(dto.code, 'A budget line', async (manager) => {
      const repository = manager.getRepository(BudgetLine);
      const line = await repository.save(
        repository.create({ code: dto.code, label: dto.label, active: true }),
      );

      await this.audit.record(manager, {
        actorUserId: actor.access.userId,
        action: 'BUDGET_LINE_CREATED',
        entityType: 'BUDGET_LINE',
        entityId: line.id,
        correlationId: actor.correlationId,
        after: { code: line.code, label: line.label, active: line.active },
      });

      return line;
    });
  }

  async updateBudgetLine(
    id: string,
    dto: UpdateBudgetLineDto,
    actor: FinanceActor,
  ) {
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(BudgetLine);
      const line = await repository.findOne({
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });

      if (!line) {
        throw financeErrors.notFound('Budget line');
      }

      assertVersion(line, dto.version);
      const before = { label: line.label, active: line.active };

      if (dto.label !== undefined) line.label = dto.label;
      if (dto.active !== undefined) line.active = dto.active;

      const saved = await repository.save(line);

      await this.audit.record(manager, {
        actorUserId: actor.access.userId,
        action: 'BUDGET_LINE_UPDATED',
        entityType: 'BUDGET_LINE',
        entityId: saved.id,
        correlationId: actor.correlationId,
        before,
        after: { label: saved.label, active: saved.active },
      });

      return saved;
    });
  }

  // --------------------------------------------------------------- mapping

  /** Every mapping the category ever had, newest first. */
  async findCategoryMappings(categoryId: string) {
    await this.requireCategory(categoryId);

    const items = await this.mappingsRepository.find({
      where: { categoryId },
      relations: { budgetLine: true },
      order: { effectiveFrom: 'DESC' },
    });

    return { items, total: items.length, limit: items.length, offset: 0 };
  }

  /**
   * From `effectiveFrom` on, the category reports under this budget line.
   * Earlier days keep whatever mapping they had.
   */
  async setCategoryBudgetLine(
    categoryId: string,
    dto: SetCategoryBudgetLineDto,
    actor: FinanceActor,
  ) {
    return this.dataSource.transaction(async (manager) => {
      const category = await manager
        .getRepository(ExpenseCategory)
        .findOne({ where: { id: categoryId } });

      if (!category) {
        throw financeErrors.notFound('Expense category');
      }

      const line = await manager
        .getRepository(BudgetLine)
        .findOne({ where: { id: dto.budgetLineId } });

      if (!line || !line.active) {
        throw financeErrors.invalid(
          FinanceErrorCode.INVALID_MAPPING,
          'Unknown or inactive budget line',
          { budgetLineId: dto.budgetLineId },
        );
      }

      const repository = manager.getRepository(CategoryBudgetLineMapping);

      if (
        await repository.findOne({
          where: { categoryId, effectiveFrom: dto.effectiveFrom },
        })
      ) {
        throw financeErrors.conflict(
          FinanceErrorCode.INVALID_MAPPING,
          'This category already has a mapping starting that day',
          { effectiveFrom: dto.effectiveFrom },
        );
      }

      const mapping = await repository.save(
        repository.create({
          categoryId,
          budgetLineId: line.id,
          effectiveFrom: dto.effectiveFrom,
          createdById: actor.access.userId,
        }),
      );

      await this.audit.record(manager, {
        actorUserId: actor.access.userId,
        action: 'CATEGORY_BUDGET_LINE_SET',
        entityType: 'EXPENSE_CATEGORY',
        entityId: categoryId,
        correlationId: actor.correlationId,
        after: {
          mappingId: mapping.id,
          budgetLineId: line.id,
          budgetLineCode: line.code,
          effectiveFrom: mapping.effectiveFrom,
        },
      });

      return { ...mapping, budgetLine: line };
    });
  }

  // --------------------------------------------------------------- helpers

  private async requireCategory(id: string): Promise<ExpenseCategory> {
    const category = await this.categoriesRepository.findOne({ where: { id } });

    if (!category) {
      throw financeErrors.notFound('Expense category');
    }

    return category;
  }

  private async insertUnique<T>(
    code: string,
    what: string,
    work: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.dataSource.transaction(work);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw financeErrors.conflict(
          FinanceErrorCode.DUPLICATE_CODE,
          `${what} with code ${code} already exists`,
        );
      }

      throw error;
    }
  }

  private cleanAliases(aliases: string[] | undefined): string[] {
    return [
      ...new Set((aliases ?? []).map((alias) => alias.trim()).filter(Boolean)),
    ];
  }

  private categorySnapshot(category: ExpenseCategory) {
    return {
      code: category.code,
      label: category.label,
      aliases: category.aliases,
      active: category.active,
    };
  }
}
