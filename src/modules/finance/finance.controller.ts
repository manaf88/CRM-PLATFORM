import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseFilters,
  UseGuards,
} from '@nestjs/common';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { FinanceAccess } from './access/finance-access.service';
import {
  CorrelationId,
  CurrentFinanceAccess,
  FinanceGuard,
  FinanceRoute,
} from './access/finance.guard';
import { RoleAssignmentsService } from './access/role-assignments.service';
import { FinanceAuditService } from './audit/finance-audit.service';
import { CashboxesService } from './cashboxes/cashboxes.service';
import { ClassificationsService } from './classifications/classifications.service';
import { FinanceActor } from './common/finance-actor';
import { FinanceExceptionFilter } from './common/finance-exception.filter';
import { FinanceAuditQueryDto } from './dto/finance-audit-query.dto';
import {
  CashboxActionDto,
  CashboxStatusChangeDto,
  CreateBudgetLineDto,
  CreateCashboxDto,
  CreateCurrencyDto,
  CreateExpenseCategoryDto,
  CreateFinancialPeriodDto,
  CreateFinancialUnitDto,
  DictionaryQueryDto,
  EligibleUsersQueryDto,
  FindCashboxesQueryDto,
  FindPeriodsQueryDto,
  FindRoleAssignmentsQueryDto,
  GrantFinanceRoleDto,
  RevokeFinanceRoleDto,
  SetCategoryBudgetLineDto,
  UpdateBudgetLineDto,
  UpdateCashboxDto,
  UpdateCurrencyDto,
  UpdateExpenseCategoryDto,
  UpdateFinancialUnitDto,
} from './dto/finance.dto';
import { FinanceAction } from './enums/finance-action.enum';
import { PeriodsService } from './periods/periods.service';
import { FinanceSettingsService } from './settings/finance-settings.service';

const actorOf = (
  access: FinanceAccess,
  correlationId: string,
): FinanceActor => ({
  access,
  correlationId,
});

/**
 * Everything under /api/finance. Agency-wide, not per client: no companyId in
 * the path, and the client guards are not involved.
 */
@UseGuards(JwtAuthGuard, FinanceGuard)
@UseFilters(FinanceExceptionFilter)
@Controller('finance')
export class FinanceController {
  constructor(
    private readonly settings: FinanceSettingsService,
    private readonly cashboxes: CashboxesService,
    private readonly classifications: ClassificationsService,
    private readonly periods: PeriodsService,
    private readonly roleAssignments: RoleAssignmentsService,
    private readonly audit: FinanceAuditService,
  ) {}

  // --------------------------------------------------------------- access

  /** What the caller may do — answered for any signed-in user. */
  @FinanceRoute('SELF')
  @Get('permissions/me')
  permissionsMe(@CurrentFinanceAccess() access: FinanceAccess) {
    return access.describe();
  }

  @FinanceRoute(FinanceAction.MANAGE_ROLE_ASSIGNMENTS)
  @Get('role-assignments')
  findRoleAssignments(
    @Query() query: FindRoleAssignmentsQueryDto,
    @CurrentFinanceAccess() access: FinanceAccess,
  ) {
    return this.roleAssignments.findAll(query, access);
  }

  /** CQ-38: staff the caller may appoint, without platform-admin rights. */
  @FinanceRoute(FinanceAction.MANAGE_ROLE_ASSIGNMENTS)
  @Get('role-assignments/eligible-users')
  findEligibleUsers(
    @Query() query: EligibleUsersQueryDto,
    @CurrentFinanceAccess() access: FinanceAccess,
  ) {
    return this.roleAssignments.findEligibleUsers(query, access);
  }

  @FinanceRoute(FinanceAction.MANAGE_ROLE_ASSIGNMENTS)
  @Post('role-assignments')
  grantRole(
    @Body() dto: GrantFinanceRoleDto,
    @CurrentFinanceAccess() access: FinanceAccess,
    @CorrelationId() correlationId: string,
  ) {
    return this.roleAssignments.grant(dto, actorOf(access, correlationId));
  }

  @FinanceRoute(FinanceAction.MANAGE_ROLE_ASSIGNMENTS)
  @HttpCode(HttpStatus.OK)
  @Post('role-assignments/:id/revoke')
  revokeRole(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RevokeFinanceRoleDto,
    @CurrentFinanceAccess() access: FinanceAccess,
    @CorrelationId() correlationId: string,
  ) {
    return this.roleAssignments.revoke(id, dto, actorOf(access, correlationId));
  }

  // ---------------------------------------------------------------- units

  @FinanceRoute(FinanceAction.VIEW_DICTIONARIES)
  @Get('units')
  findUnits(@Query() query: DictionaryQueryDto) {
    return this.settings.findUnits(query);
  }

  @FinanceRoute(FinanceAction.VIEW_DICTIONARIES)
  @Get('units/:id')
  findUnit(@Param('id', ParseUUIDPipe) id: string) {
    return this.settings.findUnit(id);
  }

  @FinanceRoute(FinanceAction.MANAGE_UNITS)
  @Post('units')
  createUnit(
    @Body() dto: CreateFinancialUnitDto,
    @CurrentFinanceAccess() access: FinanceAccess,
    @CorrelationId() correlationId: string,
  ) {
    return this.settings.createUnit(dto, actorOf(access, correlationId));
  }

  @FinanceRoute(FinanceAction.MANAGE_UNITS)
  @Patch('units/:id')
  updateUnit(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateFinancialUnitDto,
    @CurrentFinanceAccess() access: FinanceAccess,
    @CorrelationId() correlationId: string,
  ) {
    return this.settings.updateUnit(id, dto, actorOf(access, correlationId));
  }

  // ----------------------------------------------------------- currencies

  @FinanceRoute(FinanceAction.VIEW_DICTIONARIES)
  @Get('currencies')
  findCurrencies(@Query() query: DictionaryQueryDto) {
    return this.settings.findCurrencies(query);
  }

  @FinanceRoute(FinanceAction.MANAGE_CURRENCIES)
  @Post('currencies')
  createCurrency(
    @Body() dto: CreateCurrencyDto,
    @CurrentFinanceAccess() access: FinanceAccess,
    @CorrelationId() correlationId: string,
  ) {
    return this.settings.createCurrency(dto, actorOf(access, correlationId));
  }

  @FinanceRoute(FinanceAction.MANAGE_CURRENCIES)
  @Patch('currencies/:code')
  updateCurrency(
    @Param('code') code: string,
    @Body() dto: UpdateCurrencyDto,
    @CurrentFinanceAccess() access: FinanceAccess,
    @CorrelationId() correlationId: string,
  ) {
    return this.settings.updateCurrency(
      code,
      dto,
      actorOf(access, correlationId),
    );
  }

  // ------------------------------------------------------------ cashboxes

  @FinanceRoute(FinanceAction.VIEW_CASHBOXES)
  @Get('cashboxes')
  findCashboxes(
    @Query() query: FindCashboxesQueryDto,
    @CurrentFinanceAccess() access: FinanceAccess,
    @CorrelationId() correlationId: string,
  ) {
    return this.cashboxes.findAll(query, actorOf(access, correlationId));
  }

  @FinanceRoute(FinanceAction.VIEW_CASHBOXES)
  @Get('cashboxes/:id')
  findCashbox(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentFinanceAccess() access: FinanceAccess,
    @CorrelationId() correlationId: string,
  ) {
    return this.cashboxes.findOne(id, actorOf(access, correlationId));
  }

  @FinanceRoute(FinanceAction.MANAGE_CASHBOXES)
  @Post('cashboxes')
  createCashbox(
    @Body() dto: CreateCashboxDto,
    @CurrentFinanceAccess() access: FinanceAccess,
    @CorrelationId() correlationId: string,
  ) {
    return this.cashboxes.create(dto, actorOf(access, correlationId));
  }

  @FinanceRoute(FinanceAction.MANAGE_CASHBOXES)
  @Patch('cashboxes/:id')
  updateCashbox(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCashboxDto,
    @CurrentFinanceAccess() access: FinanceAccess,
    @CorrelationId() correlationId: string,
  ) {
    return this.cashboxes.update(id, dto, actorOf(access, correlationId));
  }

  /**
   * One independent FM or GM approves a proposed cashbox and its opening
   * balance together; the same step activates it (OD-11).
   */
  @FinanceRoute(FinanceAction.APPROVE_CASHBOX_OPENING)
  @HttpCode(HttpStatus.OK)
  @Post('cashboxes/:id/approve-opening')
  approveOpening(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CashboxActionDto,
    @CurrentFinanceAccess() access: FinanceAccess,
    @CorrelationId() correlationId: string,
  ) {
    return this.cashboxes.approveOpening(
      id,
      dto,
      actorOf(access, correlationId),
    );
  }

  /** Withdraws a pending proposal, or deactivates an approved cashbox (OD-11). */
  @FinanceRoute(FinanceAction.CHANGE_CASHBOX_STATUS)
  @HttpCode(HttpStatus.OK)
  @Post('cashboxes/:id/deactivate')
  deactivateCashbox(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CashboxStatusChangeDto,
    @CurrentFinanceAccess() access: FinanceAccess,
    @CorrelationId() correlationId: string,
  ) {
    return this.cashboxes.changeStatus(
      id,
      false,
      dto,
      actorOf(access, correlationId),
    );
  }

  /**
   * Reactivates a previously approved cashbox (OD-11). A proposal is
   * activated by approve-opening, never here.
   */
  @FinanceRoute(FinanceAction.CHANGE_CASHBOX_STATUS)
  @HttpCode(HttpStatus.OK)
  @Post('cashboxes/:id/activate')
  activateCashbox(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CashboxStatusChangeDto,
    @CurrentFinanceAccess() access: FinanceAccess,
    @CorrelationId() correlationId: string,
  ) {
    return this.cashboxes.changeStatus(
      id,
      true,
      dto,
      actorOf(access, correlationId),
    );
  }

  // ------------------------------------------------------ classifications

  @FinanceRoute(FinanceAction.VIEW_DICTIONARIES)
  @Get('expense-categories')
  findCategories(@Query() query: DictionaryQueryDto) {
    return this.classifications.findCategories(query);
  }

  @FinanceRoute(FinanceAction.MANAGE_CLASSIFICATIONS)
  @Post('expense-categories')
  createCategory(
    @Body() dto: CreateExpenseCategoryDto,
    @CurrentFinanceAccess() access: FinanceAccess,
    @CorrelationId() correlationId: string,
  ) {
    return this.classifications.createCategory(
      dto,
      actorOf(access, correlationId),
    );
  }

  @FinanceRoute(FinanceAction.MANAGE_CLASSIFICATIONS)
  @Patch('expense-categories/:id')
  updateCategory(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateExpenseCategoryDto,
    @CurrentFinanceAccess() access: FinanceAccess,
    @CorrelationId() correlationId: string,
  ) {
    return this.classifications.updateCategory(
      id,
      dto,
      actorOf(access, correlationId),
    );
  }

  @FinanceRoute(FinanceAction.VIEW_DICTIONARIES)
  @Get('expense-categories/:id/budget-lines')
  findCategoryMappings(@Param('id', ParseUUIDPipe) id: string) {
    return this.classifications.findCategoryMappings(id);
  }

  @FinanceRoute(FinanceAction.MANAGE_CLASSIFICATIONS)
  @Post('expense-categories/:id/budget-lines')
  setCategoryBudgetLine(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetCategoryBudgetLineDto,
    @CurrentFinanceAccess() access: FinanceAccess,
    @CorrelationId() correlationId: string,
  ) {
    return this.classifications.setCategoryBudgetLine(
      id,
      dto,
      actorOf(access, correlationId),
    );
  }

  @FinanceRoute(FinanceAction.VIEW_DICTIONARIES)
  @Get('budget-lines')
  findBudgetLines(@Query() query: DictionaryQueryDto) {
    return this.classifications.findBudgetLines(query);
  }

  @FinanceRoute(FinanceAction.MANAGE_CLASSIFICATIONS)
  @Post('budget-lines')
  createBudgetLine(
    @Body() dto: CreateBudgetLineDto,
    @CurrentFinanceAccess() access: FinanceAccess,
    @CorrelationId() correlationId: string,
  ) {
    return this.classifications.createBudgetLine(
      dto,
      actorOf(access, correlationId),
    );
  }

  @FinanceRoute(FinanceAction.MANAGE_CLASSIFICATIONS)
  @Patch('budget-lines/:id')
  updateBudgetLine(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateBudgetLineDto,
    @CurrentFinanceAccess() access: FinanceAccess,
    @CorrelationId() correlationId: string,
  ) {
    return this.classifications.updateBudgetLine(
      id,
      dto,
      actorOf(access, correlationId),
    );
  }

  // --------------------------------------------------------------- periods

  @FinanceRoute(FinanceAction.VIEW_DICTIONARIES)
  @Get('periods')
  findPeriods(@Query() query: FindPeriodsQueryDto) {
    return this.periods.findAll(query);
  }

  @FinanceRoute(FinanceAction.MANAGE_PERIODS)
  @Post('periods')
  createPeriod(
    @Body() dto: CreateFinancialPeriodDto,
    @CurrentFinanceAccess() access: FinanceAccess,
    @CorrelationId() correlationId: string,
  ) {
    return this.periods.create(dto, actorOf(access, correlationId));
  }

  // ----------------------------------------------------------------- audit

  @FinanceRoute(FinanceAction.VIEW_AUDIT)
  @Get('audit-logs')
  findAuditLogs(
    @Query() query: FinanceAuditQueryDto,
    @CurrentFinanceAccess() access: FinanceAccess,
  ) {
    return this.audit.find(query, access);
  }
}
