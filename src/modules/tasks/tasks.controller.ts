import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';

import { CompanyRoles } from '../../common/decorators/company-roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { CompanyAccessGuard } from '../../common/guards/company-access.guard';
import { CompanyRolesGuard } from '../../common/guards/company-roles.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { RequestUser } from '../auth/types/request-user.type';
import { CompanyMembershipRole } from '../memberships/enums/company-membership-role.enum';
import { ApprovalQueueQueryDto } from './dto/approval-queue-query.dto';
import { CreateTaskCommentDto } from './dto/create-task-comment.dto';
import { CreateTaskDto } from './dto/create-task.dto';
import { FindTasksQueryDto } from './dto/find-tasks-query.dto';
import { RequestTaskChangesDto } from './dto/request-task-changes.dto';
import { ResolveApproverQueryDto } from './dto/resolve-approver-query.dto';
import { SubmitTaskStepDto } from './dto/submit-task-step.dto';
import { UpdateTaskStatusDto } from './dto/update-task-status.dto';
import { UpdateTaskDto } from './dto/update-task.dto';
import { TasksService } from './tasks.service';

const TASK_VIEW_ROLES = [
  CompanyMembershipRole.ACCOUNT_MANAGER,
  CompanyMembershipRole.SUPPORTER,
  CompanyMembershipRole.COPYWRITER,
  CompanyMembershipRole.SOFTWARE_DEVELOPER,
  CompanyMembershipRole.DESIGNER,
  CompanyMembershipRole.ART_DIRECTOR,
  CompanyMembershipRole.MARKETING_MANAGER,
  CompanyMembershipRole.VIDEO_EDITOR,
  CompanyMembershipRole.VIDEOGRAPHER,
  CompanyMembershipRole.SOCIAL_MEDIA_MANAGER,
  CompanyMembershipRole.CLIENT_OWNER,
  CompanyMembershipRole.CLIENT_REVIEWER,
  CompanyMembershipRole.SALES_AGENT,
];

const TASK_ASSIGN_ROLES = [
  CompanyMembershipRole.ACCOUNT_MANAGER,
  CompanyMembershipRole.SUPPORTER,
  CompanyMembershipRole.SOCIAL_MEDIA_MANAGER,
  // The design lead passes design work to the designers.
  CompanyMembershipRole.ART_DIRECTOR,
  CompanyMembershipRole.MARKETING_MANAGER,
];

const TASK_WORK_ROLES = [
  CompanyMembershipRole.ACCOUNT_MANAGER,
  CompanyMembershipRole.SUPPORTER,
  CompanyMembershipRole.COPYWRITER,
  CompanyMembershipRole.SOFTWARE_DEVELOPER,
  CompanyMembershipRole.DESIGNER,
  CompanyMembershipRole.ART_DIRECTOR,
  CompanyMembershipRole.MARKETING_MANAGER,
  CompanyMembershipRole.VIDEO_EDITOR,
  CompanyMembershipRole.VIDEOGRAPHER,
  CompanyMembershipRole.SOCIAL_MEDIA_MANAGER,
  CompanyMembershipRole.SALES_AGENT,
];

@UseGuards(JwtAuthGuard, CompanyAccessGuard, CompanyRolesGuard)
@Controller('companies/:companyId/tasks')
export class TasksController {
  constructor(private readonly tasksService: TasksService) {}

  @CompanyRoles(...TASK_ASSIGN_ROLES)
  @Post()
  create(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Body() dto: CreateTaskDto,
    @CurrentUser() currentUser: RequestUser,
  ) {
    return this.tasksService.create(companyId, dto, currentUser);
  }

  @CompanyRoles(...TASK_VIEW_ROLES)
  @Get()
  findAll(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Query() query: FindTasksQueryDto,
    @CurrentUser() currentUser: RequestUser,
  ) {
    return this.tasksService.findAll(companyId, query, currentUser);
  }
  @CompanyRoles(...TASK_VIEW_ROLES)
  @Get('my')
  findMyTasks(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Query() query: FindTasksQueryDto,
    @CurrentUser() currentUser: RequestUser,
  ) {
    return this.tasksService.findAll(
      companyId,
      {
        ...query,
        assignedToId: currentUser.id,
      },
      currentUser,
    );
  }
  /**
   * Everything waiting on the caller. Kept to the people who do the work:
   * an internal approval queue is not something a client should see.
   */
  @CompanyRoles(...TASK_WORK_ROLES)
  @Get('approval-queue')
  findApprovalQueue(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Query() query: ApprovalQueueQueryDto,
    @CurrentUser() currentUser: RequestUser,
  ) {
    return this.tasksService.findApprovalQueue(companyId, query, currentUser);
  }

  /** What the create form should pre-fill its approver picker with. */
  @CompanyRoles(...TASK_ASSIGN_ROLES)
  @Get('resolve-approver')
  resolveApprover(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Query() query: ResolveApproverQueryDto,
  ) {
    return this.tasksService.resolveApprover(companyId, query);
  }

  @CompanyRoles(...TASK_VIEW_ROLES)
  @Get(':taskId')
  findOne(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @CurrentUser() currentUser: RequestUser,
  ) {
    return this.tasksService.findOne(companyId, taskId, currentUser);
  }

  /** Issues a draft. Only its author, or an admin. */
  @CompanyRoles(...TASK_ASSIGN_ROLES)
  @HttpCode(HttpStatus.OK)
  @Post(':taskId/publish-draft')
  publishDraft(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @CurrentUser() currentUser: RequestUser,
  ) {
    return this.tasksService.publishDraft(companyId, taskId, currentUser);
  }

  /** Throws a draft away. Issued tasks are cancelled, never deleted. */
  @CompanyRoles(...TASK_ASSIGN_ROLES)
  @HttpCode(HttpStatus.NO_CONTENT)
  @Delete(':taskId')
  deleteDraft(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @CurrentUser() currentUser: RequestUser,
  ) {
    return this.tasksService.deleteDraft(companyId, taskId, currentUser);
  }

  @CompanyRoles(...TASK_ASSIGN_ROLES)
  @Patch(':taskId')
  update(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @Body() dto: UpdateTaskDto,
    @CurrentUser() currentUser: RequestUser,
  ) {
    return this.tasksService.update(companyId, taskId, dto, currentUser);
  }

  @CompanyRoles(...TASK_WORK_ROLES)
  @Patch(':taskId/status')
  updateStatus(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @Body() dto: UpdateTaskStatusDto,
    @CurrentUser() currentUser: RequestUser,
  ) {
    return this.tasksService.updateStatus(companyId, taskId, dto, currentUser);
  }

  @CompanyRoles(...TASK_WORK_ROLES)
  @HttpCode(HttpStatus.OK)
  @Post(':taskId/submit-for-review')
  submitForReview(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @Body() dto: SubmitTaskStepDto,
    @CurrentUser() currentUser: RequestUser,
  ) {
    return this.tasksService.submitForReview(
      companyId,
      taskId,
      currentUser,
      dto,
    );
  }

  @CompanyRoles(...TASK_WORK_ROLES)
  @HttpCode(HttpStatus.OK)
  @Post(':taskId/approve')
  approve(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @CurrentUser() currentUser: RequestUser,
  ) {
    return this.tasksService.approve(companyId, taskId, currentUser);
  }

  @CompanyRoles(...TASK_WORK_ROLES)
  @HttpCode(HttpStatus.OK)
  @Post(':taskId/request-changes')
  requestChanges(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @Body() dto: RequestTaskChangesDto,
    @CurrentUser() currentUser: RequestUser,
  ) {
    return this.tasksService.requestChanges(
      companyId,
      taskId,
      dto,
      currentUser,
    );
  }

  @CompanyRoles(...TASK_VIEW_ROLES)
  @Post(':taskId/comments')
  addComment(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @Body() dto: CreateTaskCommentDto,
    @CurrentUser() currentUser: RequestUser,
  ) {
    return this.tasksService.addComment(companyId, taskId, dto, currentUser);
  }

  @CompanyRoles(...TASK_VIEW_ROLES)
  @Get(':taskId/comments')
  findComments(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('taskId', ParseUUIDPipe) taskId: string,
  ) {
    return this.tasksService.findComments(companyId, taskId);
  }

  // Attachments live in the attachments module now — same three paths, one
  // implementation shared with posts, campaigns, leads and the brand profile.

  @CompanyRoles(...TASK_VIEW_ROLES)
  @Get(':taskId/activity-logs')
  findActivityLogs(
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Param('taskId', ParseUUIDPipe) taskId: string,
  ) {
    return this.tasksService.findActivityLogs(companyId, taskId);
  }
}
