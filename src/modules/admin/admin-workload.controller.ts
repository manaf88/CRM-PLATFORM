import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  UseGuards,
} from '@nestjs/common';

import { PlatformRoles } from '../../common/decorators/platform-roles.decorator';
import { PlatformRolesGuard } from '../../common/guards/platform-roles.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PlatformRole } from '../users/enums/platform-role.enum';
import { AdminWorkloadService } from './admin-workload.service';
import {
  WorkloadAssignmentsQueryDto,
  WorkloadReviewsQueryDto,
  WorkloadSummaryQueryDto,
} from './dto/workload-query.dto';

/**
 * Employee workload across every client (WL-1, WL-2, WL-3).
 *
 * Super Admin and Agency Admin only — the same guards as the dashboard; a
 * company role grants nothing here. Read-only: nothing is written, marked
 * seen or notified. No workspace header: these routes are not per client.
 */
@UseGuards(JwtAuthGuard, PlatformRolesGuard)
@PlatformRoles(PlatformRole.SUPER_ADMIN, PlatformRole.AGENCY_ADMIN)
@Controller('admin/workload')
export class AdminWorkloadController {
  constructor(private readonly workloadService: AdminWorkloadService) {}

  @Get()
  getSummary(@Query() query: WorkloadSummaryQueryDto) {
    return this.workloadService.getSummary(query);
  }

  @Get('employees/:employeeId/assignments')
  getAssignments(
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
    @Query() query: WorkloadAssignmentsQueryDto,
  ) {
    return this.workloadService.getAssignments(employeeId, query);
  }

  @Get('employees/:employeeId/reviews')
  getReviews(
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
    @Query() query: WorkloadReviewsQueryDto,
  ) {
    return this.workloadService.getReviews(employeeId, query);
  }
}
