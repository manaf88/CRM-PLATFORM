import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { MembershipsModule } from '../memberships/memberships.module';
import { FinanceAccessService } from './access/finance-access.service';
import { FinanceGuard } from './access/finance.guard';
import { RoleAssignmentsService } from './access/role-assignments.service';
import { FinanceAuditService } from './audit/finance-audit.service';
import { CashboxesService } from './cashboxes/cashboxes.service';
import { ClassificationsService } from './classifications/classifications.service';
import { BudgetLine } from './entities/budget-line.entity';
import { Cashbox } from './entities/cashbox.entity';
import { CategoryBudgetLineMapping } from './entities/category-budget-line-mapping.entity';
import { Currency } from './entities/currency.entity';
import { ExpenseCategory } from './entities/expense-category.entity';
import { FinanceAuditLog } from './entities/finance-audit-log.entity';
import { FinanceRoleAssignment } from './entities/finance-role-assignment.entity';
import { FinancialPeriod } from './entities/financial-period.entity';
import { FinancialUnit } from './entities/financial-unit.entity';
import { FinanceController } from './finance.controller';
import { PeriodsService } from './periods/periods.service';
import { FinanceSettingsService } from './settings/finance-settings.service';

/**
 * Finance — Sprint 01 foundation (FIN-BE-002–010, 037): units, currencies,
 * cashboxes, categories, budget lines, periods, finance roles with unit
 * scope, and the append-only audit log. No money moves yet.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      FinancialUnit,
      Currency,
      Cashbox,
      ExpenseCategory,
      BudgetLine,
      CategoryBudgetLineMapping,
      FinancialPeriod,
      FinanceRoleAssignment,
      FinanceAuditLog,
    ]),
    MembershipsModule,
  ],
  controllers: [FinanceController],
  providers: [
    FinanceAccessService,
    FinanceGuard,
    RoleAssignmentsService,
    FinanceAuditService,
    FinanceSettingsService,
    CashboxesService,
    ClassificationsService,
    PeriodsService,
  ],
  exports: [FinanceAccessService, FinanceAuditService, PeriodsService],
})
export class FinanceModule {}
