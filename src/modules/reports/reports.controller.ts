import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { CompanyAccessGuard } from '../../common/guards/company-access.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { RequestUser } from '../auth/types/request-user.type';
import { CreateMonthlyReportDto } from './dto/create-monthly-report.dto';
import { ReportOverviewQueryDto } from './dto/report-overview-query.dto';
import { SetReportClientVisibilityDto } from './dto/set-report-client-visibility.dto';
import { ReportSharesService } from './report-shares.service';
import { ReportsService } from './reports.service';
import { clientMetrics, clientReportView } from '../../common/client-views';
import { MembershipsService } from '../memberships/memberships.service';
import { CompanyRoles } from 'src/common/decorators/company-roles.decorator';
import { CompanyRolesGuard } from 'src/common/guards/company-roles.guard';
import { CompanyMembershipRole } from '../memberships/enums/company-membership-role.enum';

@UseGuards(JwtAuthGuard, CompanyAccessGuard)
@Controller('companies/:companyId/reports')
export class ReportsController {
  constructor(
    private readonly reportsService: ReportsService,
    private readonly sharesService: ReportSharesService,
    private readonly membershipsService: MembershipsService,
  ) {}
  @UseGuards(CompanyRolesGuard)
  @CompanyRoles(
    CompanyMembershipRole.ACCOUNT_MANAGER,
    CompanyMembershipRole.SUPPORTER,
    CompanyMembershipRole.CLIENT_OWNER,
  )
  @Get('overview')
  async getOverview(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Query() query: ReportOverviewQueryDto,
    @CurrentUser() currentUser: RequestUser,
  ) {
    const overview = await this.reportsService.getOverview(companyId, query);

    // The client's own people get it without the lead pipeline (BE-15).
    return (await this.isClient(currentUser, companyId))
      ? { ...overview, metrics: clientMetrics(overview.metrics) }
      : overview;
  }
  @UseGuards(CompanyRolesGuard)
  @CompanyRoles(
    CompanyMembershipRole.ACCOUNT_MANAGER,
    CompanyMembershipRole.SUPPORTER,
  )
  @Post('monthly')
  createMonthlyReport(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Body() dto: CreateMonthlyReportDto,
    @CurrentUser() currentUser: RequestUser,
  ) {
    return this.reportsService.createMonthlyReport(companyId, dto, currentUser);
  }

  @UseGuards(CompanyRolesGuard)
  @CompanyRoles(
    CompanyMembershipRole.ACCOUNT_MANAGER,
    CompanyMembershipRole.SUPPORTER,
  )
  @Post(':reportId/share')
  share(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('reportId', ParseUUIDPipe) reportId: string,
    @Query('rotate') rotate: string | undefined,
    @CurrentUser() currentUser: RequestUser,
  ) {
    return this.sharesService.share(
      companyId,
      reportId,
      currentUser,
      rotate === 'true',
    );
  }
  @UseGuards(CompanyRolesGuard)
  @CompanyRoles(
    CompanyMembershipRole.ACCOUNT_MANAGER,
    CompanyMembershipRole.SUPPORTER,
  )
  @Get(':reportId/share')
  findShare(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('reportId', ParseUUIDPipe) reportId: string,
  ) {
    return this.sharesService.findShare(companyId, reportId);
  }
  @UseGuards(CompanyRolesGuard)
  @CompanyRoles(
    CompanyMembershipRole.ACCOUNT_MANAGER,
    CompanyMembershipRole.SUPPORTER,
  )
  @HttpCode(HttpStatus.NO_CONTENT)
  @Delete(':reportId/share')
  revoke(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('reportId', ParseUUIDPipe) reportId: string,
    @CurrentUser() currentUser: RequestUser,
  ) {
    return this.sharesService.revoke(companyId, reportId, currentUser);
  }

  /**
   * Client accounts get reports without the agency's notes and without lead
   * metrics (BE-15). Which reports they get at all is decision D-2.
   */
  @Get()
  async findAll(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @CurrentUser() currentUser: RequestUser,
  ) {
    if (await this.isClient(currentUser, companyId)) {
      const visible = await this.reportsService.findClientVisible(companyId);

      return visible.map(clientReportView);
    }

    return this.reportsService.findAll(companyId);
  }

  @Get(':reportId')
  async findOne(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('reportId', ParseUUIDPipe) reportId: string,
    @CurrentUser() currentUser: RequestUser,
  ) {
    if (await this.isClient(currentUser, companyId)) {
      return clientReportView(
        await this.reportsService.findOneClientVisible(companyId, reportId),
      );
    }

    return this.reportsService.findOne(companyId, reportId);
  }

  /** D-2: the history of showing and hiding this report. */
  @UseGuards(CompanyRolesGuard)
  @CompanyRoles(
    CompanyMembershipRole.ACCOUNT_MANAGER,
    CompanyMembershipRole.SUPPORTER,
  )
  @Get(':reportId/client-visibility')
  findVisibilityHistory(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('reportId', ParseUUIDPipe) reportId: string,
  ) {
    return this.reportsService.findVisibilityHistory(companyId, reportId);
  }

  /** D-2: show the report to the client's people, or take it back. */
  @UseGuards(CompanyRolesGuard)
  @CompanyRoles(
    CompanyMembershipRole.ACCOUNT_MANAGER,
    CompanyMembershipRole.SUPPORTER,
  )
  @HttpCode(HttpStatus.OK)
  @Post(':reportId/client-visibility')
  setClientVisibility(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('reportId', ParseUUIDPipe) reportId: string,
    @Body() dto: SetReportClientVisibilityDto,
    @CurrentUser() currentUser: RequestUser,
  ) {
    return this.reportsService.setClientVisibility(
      companyId,
      reportId,
      dto.visible,
      currentUser,
    );
  }

  private isClient(currentUser: RequestUser, companyId: string) {
    return this.membershipsService.isClientOnlyMember(currentUser, companyId);
  }
}
