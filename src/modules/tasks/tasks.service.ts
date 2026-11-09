import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  Brackets,
  DataSource,
  EntityManager,
  In,
  IsNull,
  LessThan,
  Not,
  Repository,
  SelectQueryBuilder,
} from 'typeorm';

import { RequestUser } from '../auth/types/request-user.type';
import { FileEntity } from '../files/entities/file.entity';
import { MembershipsService } from '../memberships/memberships.service';
import { NotificationEntityType } from '../notifications/enums/notification-entity-type.enum';
import { NotificationType } from '../notifications/enums/notification-type.enum';
import { NotificationsService } from '../notifications/notifications.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { AttachmentEntityType } from '../attachments/enums/attachment-entity-type.enum';
import { PlatformRole } from '../users/enums/platform-role.enum';
import { ApprovalQueueQueryDto } from './dto/approval-queue-query.dto';
import { CreateTaskCommentDto } from './dto/create-task-comment.dto';
import { CreateTaskDto } from './dto/create-task.dto';
import { FindTasksQueryDto } from './dto/find-tasks-query.dto';
import { ResolveApproverQueryDto } from './dto/resolve-approver-query.dto';
import { RequestTaskChangesDto } from './dto/request-task-changes.dto';
import { UpdateTaskStatusDto } from './dto/update-task-status.dto';
import { UpdateTaskDto } from './dto/update-task.dto';
import { TaskActivityLog } from './entities/task-activity-log.entity';
import { TaskAssigneeInputDto } from './dto/task-assignee-input.dto';
import { TaskAssignee } from './entities/task-assignee.entity';
import { TaskAttachment } from './entities/task-attachment.entity';
import { TaskComment } from './entities/task-comment.entity';
import { Task } from './entities/task.entity';
import { TaskActivityAction } from './enums/task-activity-action.enum';
import { TaskAssigneeRole } from './enums/task-assignee-role.enum';
import { TaskStepStatus } from './enums/task-step-status.enum';
import { TaskApprovalErrorCode } from './enums/task-approval-error-code.enum';
import { TaskPriority } from './enums/task-priority.enum';
import { TaskRelatedEntityType } from './enums/task-related-entity-type.enum';
import { TaskStatus } from './enums/task-status.enum';
import { TaskType } from './enums/task-type.enum';
import { TaskApproverResolverService } from './task-approver-resolver.service';
import {
  TaskTypeSelection,
  selectionFromLegacyTaskType,
} from './task-type-compat';

/** How a task role reads in a notification. */
const ASSIGNEE_ROLE_LABEL: Record<TaskAssigneeRole, string> = {
  [TaskAssigneeRole.ACCOUNT_MANAGER]: 'Account Manager',
  [TaskAssigneeRole.ART_DIRECTOR]: 'Art Director',
  [TaskAssigneeRole.DESIGNER]: 'Designer',
  [TaskAssigneeRole.COPYWRITER]: 'Copywriter',
  [TaskAssigneeRole.CONTENT_CREATOR]: 'Content Creator',
  [TaskAssigneeRole.SOCIAL_MEDIA_MANAGER]: 'Social Media Manager',
  [TaskAssigneeRole.SALES_AGENT]: 'Sales Agent',
};

/** The three actions that own the IN_REVIEW state. */
type ReviewAction = 'submit-for-review' | 'approve' | 'request-changes';

@Injectable()
export class TasksService {
  private readonly logger = new Logger(TasksService.name);

  constructor(
    @InjectRepository(Task)
    private readonly tasksRepository: Repository<Task>,

    @InjectRepository(TaskComment)
    private readonly taskCommentsRepository: Repository<TaskComment>,

    @InjectRepository(TaskActivityLog)
    private readonly taskActivityLogsRepository: Repository<TaskActivityLog>,

    @InjectRepository(TaskAttachment)
    private readonly taskAttachmentsRepository: Repository<TaskAttachment>,

    @InjectRepository(FileEntity)
    private readonly filesRepository: Repository<FileEntity>,

    private readonly membershipsService: MembershipsService,
    private readonly dataSource: DataSource,
    private readonly notificationsService: NotificationsService,
    private readonly approverResolver: TaskApproverResolverService,
    private readonly attachmentsService: AttachmentsService,
  ) {}

  async create(
    companyId: string,
    dto: CreateTaskDto,
    currentUser: RequestUser,
  ): Promise<Task> {
    await this.validateAssignedUser(companyId, dto.assignedToId);
    await this.validateApprover(companyId, dto.approverId);
    this.validateRelatedEntityInput(dto);

    const assignees = await this.validateAssignees(companyId, dto.assignees);

    // A task with people on it runs as a flow of steps, and the task's own
    // lead and approver are whoever holds the step that is live — at the
    // start, the first one.
    const stepped = assignees.length > 0;

    const assignedToId = stepped
      ? assignees[0].userId
      : (dto.assignedToId ?? null);

    const selection = this.taskTypeSelection(dto);
    const isDraft = dto.isDraft ?? false;

    // Naming an approver wins; otherwise the matrix answers "who approves this
    // kind of work for this client". Anything but a single clear answer leaves
    // the task without one, and the frontend asks for a name.
    const approverId = stepped
      ? (assignees[0].approverId ?? null)
      : (dto.approverId ??
        (await this.approverResolver.resolveApproverId(
          companyId,
          selection.taskTypes,
        )));

    this.warnIfSelfApproval(approverId, assignedToId);

    await this.assertSequenceIsFree(this.tasksRepository, {
      companyId,
      relatedEntityType: dto.relatedEntityType ?? null,
      relatedEntityId: dto.relatedEntityId ?? null,
      sequence: dto.sequence ?? null,
    });

    const savedTask = await this.dataSource
      .transaction(async (manager) => {
        const taskRepository = manager.getRepository(Task);
        const activityRepository = manager.getRepository(TaskActivityLog);

        const task = taskRepository.create({
          companyId,
          title: dto.title.trim(),
          description: this.cleanOptionalString(dto.description),
          taskTypes: selection.taskTypes,
          customTaskType: selection.customTaskType,
          isDraft,
          priority: dto.priority ?? TaskPriority.MEDIUM,
          assignedToId,
          approverId,
          relatedEntityType: dto.relatedEntityType ?? null,
          relatedEntityId: dto.relatedEntityId ?? null,
          sequence: dto.sequence ?? null,
          dueDate: dto.dueDate ? new Date(dto.dueDate) : null,
          notes: this.cleanOptionalString(dto.notes),
          createdById: currentUser.id,
          updatedById: currentUser.id,
        });

        const savedTask = await taskRepository.save(task);

        const activity = activityRepository.create({
          companyId,
          taskId: savedTask.id,
          userId: currentUser.id,
          action: TaskActivityAction.CREATED,
          metadata: {
            title: savedTask.title,
            assignedToId: savedTask.assignedToId,
            approverId: savedTask.approverId,
            approverResolvedFromMatrix: !dto.approverId && !!approverId,
            priority: savedTask.priority,
            taskTypes: savedTask.taskTypes,
            customTaskType: savedTask.customTaskType,
            isDraft: savedTask.isDraft,
            relatedEntityType: savedTask.relatedEntityType,
            relatedEntityId: savedTask.relatedEntityId,
          },
        });

        await activityRepository.save(activity);

        const steps = await this.saveAssignees(manager, {
          companyId,
          taskId: savedTask.id,
          assignees,
          assignedById: currentUser.id,
          firstStepNumber: 1,
          // A draft's flow has not begun: nobody's turn yet.
          reachFirst: !isDraft,
        });

        // Same transaction as the task: a create that fails leaves no
        // attachment rows pointing at a task that does not exist.
        await this.attachmentsService.attachMany(manager, {
          companyId,
          entityType: AttachmentEntityType.TASK,
          entityId: savedTask.id,
          fileIds: dto.attachmentFileIds ?? [],
          links: dto.attachmentLinks ?? [],
          texts: dto.attachmentTexts ?? [],
          uploadedById: currentUser.id,
        });

        return { savedTask, steps };
      })
      .then(async ({ savedTask, steps }) => {
        // A draft tells nobody anything. Otherwise: in a flow, only the person
        // whose turn it is hears about it; the rest are told when it reaches
        // them.
        if (!savedTask.isDraft) {
          if (steps.length > 0) {
            await this.notifyStepReady(
              savedTask,
              steps[0],
              steps.length,
              currentUser,
            );
          } else {
            await this.notifyTaskAssigned({ task: savedTask, currentUser });
          }
        }

        return savedTask;
      });

    // Re-read so the response carries assignedTo and approver as objects, the
    // same as every other endpoint that returns a task.
    return this.findOne(companyId, savedTask.id);
  }

  async findAll(
    companyId: string,
    query: FindTasksQueryDto,
    currentUser?: RequestUser,
  ) {
    const limit = query.limit ?? 25;
    const offset = query.offset ?? 0;

    const qb = this.tasksRepository
      .createQueryBuilder('task')
      .where('task.companyId = :companyId', { companyId });

    this.selectTaskPeople(qb);

    // Drafts are a private notebook: the list is either issued tasks, or the
    // caller's own drafts — never anybody else's.
    if (query.drafts) {
      qb.andWhere('task.isDraft = true').andWhere(
        'task.createdById = :draftOwnerId',
        { draftOwnerId: currentUser?.id ?? null },
      );
    } else {
      qb.andWhere('task.isDraft = false');
    }

    if (query.status) {
      qb.andWhere('task.status = :status', { status: query.status });
    }

    if (query.priority) {
      qb.andWhere('task.priority = :priority', {
        priority: query.priority,
      });
    }

    if (query.taskType) {
      qb.andWhere(':taskType = ANY(task.taskTypes)', {
        taskType: query.taskType,
      });
    }

    // "Assigned to" means on the task in any role, not only the lead —
    // otherwise the account manager on a task never sees it in My tasks.
    if (query.assignedToId) {
      qb.andWhere(
        new Brackets((inner) => {
          inner.where('task.assignedToId = :assignedToId').orWhere(
            // A step that has not reached them yet is not theirs yet.
            "EXISTS (SELECT 1 FROM task_assignees ta WHERE ta.task_id = task.id AND ta.user_id = :assignedToId AND ta.status <> 'PENDING')",
          );
        }),
        { assignedToId: query.assignedToId },
      );
    }

    if (query.relatedEntityType) {
      qb.andWhere('task.relatedEntityType = :relatedEntityType', {
        relatedEntityType: query.relatedEntityType,
      });
    }

    if (query.relatedEntityId) {
      qb.andWhere('task.relatedEntityId = :relatedEntityId', {
        relatedEntityId: query.relatedEntityId,
      });
    }

    if (query.search) {
      const search = `%${query.search.trim()}%`;

      qb.andWhere(
        new Brackets((innerQb) => {
          innerQb
            .where('task.title ILIKE :search', { search })
            .orWhere('task.description ILIKE :search', { search })
            .orWhere('task.notes ILIKE :search', { search });
        }),
      );
    }

    qb.orderBy('task.dueDate', 'ASC', 'NULLS LAST')
      .addOrderBy('task.createdAt', 'DESC')
      .take(limit)
      .skip(offset);

    const [items, total] = await qb.getManyAndCount();

    return {
      items: items.map((task) => this.sortSteps(task)),
      total,
      limit,
      offset,
    };
  }

  /**
   * `currentUser` is passed by the routes and left out by internal callers.
   * When it is given, somebody else's draft answers 404 — the same as a task
   * that does not exist, because to them it does not yet.
   */
  async findOne(
    companyId: string,
    taskId: string,
    currentUser?: RequestUser,
  ): Promise<Task> {
    const qb = this.tasksRepository
      .createQueryBuilder('task')
      .where('task.id = :taskId', { taskId })
      .andWhere('task.companyId = :companyId', { companyId });

    this.selectTaskPeople(qb);

    const task = await qb.getOne();

    if (!task || (currentUser && !this.canSeeTask(task, currentUser))) {
      throw new NotFoundException('Task not found');
    }

    return this.sortSteps(task);
  }

  async update(
    companyId: string,
    taskId: string,
    dto: UpdateTaskDto,
    currentUser: RequestUser,
  ): Promise<Task> {
    await this.validateAssignedUser(companyId, dto.assignedToId);
    await this.validateApprover(companyId, dto.approverId);
    this.validateRelatedEntityInput(dto);

    const assignees =
      dto.assignees !== undefined
        ? await this.validateAssignees(companyId, dto.assignees)
        : undefined;

    const result = await this.dataSource.transaction(async (manager) => {
      const taskRepository = manager.getRepository(Task);
      const activityRepository = manager.getRepository(TaskActivityLog);

      const task = await taskRepository.findOne({
        where: {
          id: taskId,
          companyId,
        },
      });

      if (!task || !this.canSeeTask(task, currentUser)) {
        throw new NotFoundException('Task not found');
      }

      const previousAssignedToId = task.assignedToId;
      const previousApproverId = task.approverId;

      const existingStepCount = await manager
        .getRepository(TaskAssignee)
        .count({ where: { taskId: task.id } });

      const stepped =
        assignees !== undefined ? assignees.length > 0 : existingStepCount > 0;

      // In a flow the person working is whoever holds the live step, so it is
      // changed by changing the steps, not by naming somebody here.
      if (stepped && dto.assignedToId !== undefined) {
        throw new BadRequestException(
          'This task runs as a flow of steps: change the steps instead of assignedToId',
        );
      }

      const before = {
        title: task.title,
        assignedToId: task.assignedToId,
        approverId: task.approverId,
        taskTypes: task.taskTypes,
        customTaskType: task.customTaskType,
        priority: task.priority,
        dueDate: task.dueDate,
        relatedEntityType: task.relatedEntityType,
        relatedEntityId: task.relatedEntityId,
      };

      if (dto.title !== undefined) {
        task.title = dto.title.trim();
      }

      if (dto.description !== undefined) {
        task.description = this.cleanOptionalString(dto.description);
      }

      if (
        dto.taskTypes !== undefined ||
        dto.customTaskType !== undefined ||
        dto.taskType !== undefined
      ) {
        const selection = this.taskTypeSelection(dto, {
          taskTypes: task.taskTypes,
          customTaskType: task.customTaskType,
        });

        task.taskTypes = selection.taskTypes;
        task.customTaskType = selection.customTaskType;
      }

      if (dto.priority !== undefined) {
        task.priority = dto.priority;
      }

      if (dto.assignedToId !== undefined) {
        task.assignedToId = dto.assignedToId || null;
      }

      if (dto.approverId !== undefined) {
        task.approverId = dto.approverId || null;
      }

      if (dto.relatedEntityType !== undefined) {
        task.relatedEntityType = dto.relatedEntityType ?? null;
      }

      if (dto.relatedEntityId !== undefined) {
        task.relatedEntityId = dto.relatedEntityId ?? null;
      }

      if (dto.sequence !== undefined) {
        task.sequence = dto.sequence ?? null;
      }

      if (
        dto.sequence !== undefined ||
        dto.relatedEntityType !== undefined ||
        dto.relatedEntityId !== undefined
      ) {
        await this.assertSequenceIsFree(
          manager.getRepository(Task),
          {
            companyId,
            relatedEntityType: task.relatedEntityType,
            relatedEntityId: task.relatedEntityId,
            sequence: task.sequence,
          },
          task.id,
        );
      }

      if (dto.dueDate !== undefined) {
        task.dueDate = dto.dueDate ? new Date(dto.dueDate) : null;
      }

      if (dto.notes !== undefined) {
        task.notes = this.cleanOptionalString(dto.notes);
      }

      task.updatedById = currentUser.id;

      let reachedStep: TaskAssignee | null = null;
      let stepCount = 0;

      if (assignees !== undefined) {
        reachedStep = await this.replaceSteps(manager, {
          task,
          assignees,
          currentUser,
        });
      }

      if (stepped) {
        const steps = await this.loadSteps(manager, task.id);
        stepCount = steps.length;

        // "Omar is on holiday": a new approver goes on the live step.
        if (dto.approverId !== undefined) {
          const live = this.currentStep(steps);

          if (live) {
            live.approverId = dto.approverId || null;
            await manager.getRepository(TaskAssignee).save(live);
          }
        }

        if (!task.isDraft) {
          this.mirrorCurrentStep(task, steps);
        }
      }

      const savedTask = await taskRepository.save(task);

      const activity = activityRepository.create({
        companyId,
        taskId: savedTask.id,
        userId: currentUser.id,
        action: TaskActivityAction.UPDATED,
        metadata: {
          before,
          after: {
            title: savedTask.title,
            assignedToId: savedTask.assignedToId,
            approverId: savedTask.approverId,
            taskTypes: savedTask.taskTypes,
            customTaskType: savedTask.customTaskType,
            priority: savedTask.priority,
            dueDate: savedTask.dueDate,
            relatedEntityType: savedTask.relatedEntityType,
            relatedEntityId: savedTask.relatedEntityId,
          },
        },
      });

      await activityRepository.save(activity);

      // Reassigning the approver is the answer to "Omar is on holiday", so it
      // gets its own row rather than hiding inside an UPDATED blob.
      if (savedTask.approverId !== previousApproverId) {
        this.warnIfSelfApproval(savedTask.approverId, savedTask.assignedToId);

        await activityRepository.save(
          activityRepository.create({
            companyId,
            taskId: savedTask.id,
            userId: currentUser.id,
            action: TaskActivityAction.TASK_APPROVER_CHANGED,
            metadata: {
              from: previousApproverId,
              to: savedTask.approverId,
            },
          }),
        );
      }

      return {
        savedTask,
        previousAssignedToId,
        stepped,
        reachedStep,
        stepCount,
      };
    });

    if (!result.savedTask.isDraft) {
      if (result.reachedStep) {
        await this.notifyStepReady(
          result.savedTask,
          result.reachedStep,
          result.stepCount,
          currentUser,
        );
      }

      if (!result.stepped) {
        await this.notifyTaskAssigned({
          task: result.savedTask,
          currentUser,
          previousAssignedToId: result.previousAssignedToId,
        });
      }
    }

    return this.findOne(companyId, result.savedTask.id);
  }

  async updateStatus(
    companyId: string,
    taskId: string,
    dto: UpdateTaskStatusDto,
    currentUser: RequestUser,
  ) {
    // Cancelling works the same with or without steps; everything else in a
    // flow follows the live step.
    if (dto.status !== TaskStatus.CANCELED && (await this.hasSteps(taskId))) {
      return this.startStep(companyId, taskId, dto, currentUser);
    }

    const result = await this.dataSource.transaction(async (manager) => {
      const taskRepository = manager.getRepository(Task);
      const activityRepository = manager.getRepository(TaskActivityLog);

      const task = await this.lockTask(manager, companyId, taskId);

      this.assertNotDraft(task, currentUser);

      if (task.status === dto.status) {
        throw new BadRequestException(
          `Task is already in status ${dto.status}`,
        );
      }

      this.assertStatusIsNotReviewOwned(task.status, dto.status);

      const fromStatus = task.status;

      task.status = dto.status;
      task.updatedById = currentUser.id;

      if (dto.status === TaskStatus.DONE) {
        task.completedAt = new Date();
      } else {
        task.completedAt = null;
      }

      // Cancelling is the one way out of IN_REVIEW that is not an approval
      // decision, so the approver's clock stops without a verdict.
      if (dto.status === TaskStatus.CANCELED) {
        task.submittedForReviewAt = null;
      }

      // The first move to IN_PROGRESS is when work began. Only the first: a
      // task that goes back to TODO and on again has not started twice.
      const startedNow =
        dto.status === TaskStatus.IN_PROGRESS && task.startedAt === null;

      if (startedNow) {
        task.startedAt = new Date();
      }

      const savedTask = await taskRepository.save(task);

      const activity = activityRepository.create({
        companyId,
        taskId: savedTask.id,
        userId: currentUser.id,
        action: TaskActivityAction.STATUS_CHANGED,
        metadata: {
          fromStatus,
          toStatus: dto.status,
          note: this.cleanOptionalString(dto.note),
        },
      });

      const savedActivity = await activityRepository.save(activity);

      return {
        task: savedTask,
        activityLog: savedActivity,
        startedNow,
      };
    });

    await this.notifyTaskStatusChanged({
      task: result.task,
      currentUser,
    });

    if (result.startedNow) {
      await this.notifyTaskStarted({ task: result.task, currentUser });
    }

    return {
      task: await this.findOne(companyId, taskId),
      activityLog: result.activityLog,
    };
  }

  /**
   * The doer hands the task over. The row does not change hands: it keeps the
   * same assignee, so "who wrote this" survives the review.
   */
  async submitForReview(
    companyId: string,
    taskId: string,
    currentUser: RequestUser,
  ): Promise<Task> {
    if (await this.hasSteps(taskId)) {
      return this.submitStep(companyId, taskId, currentUser);
    }

    const task = await this.dataSource.transaction(async (manager) => {
      const task = await this.lockTask(manager, companyId, taskId);

      this.assertNotDraft(task, currentUser);

      this.assertActor(
        task.assignedToId,
        currentUser,
        'Only the person this task is assigned to can submit it for review',
      );

      if (!task.approverId) {
        throw new UnprocessableEntityException({
          statusCode: 422,
          error: 'Unprocessable Entity',
          code: TaskApprovalErrorCode.APPROVER_REQUIRED,
          message:
            'This task has no approver. Set one before submitting it for review.',
        });
      }

      this.assertTransition(
        task.status,
        [TaskStatus.TODO, TaskStatus.IN_PROGRESS],
        'submit-for-review',
      );

      await this.assertPreviousStagesClosed(manager, task);

      const fromStatus = task.status;

      task.status = TaskStatus.IN_REVIEW;
      task.submittedForReviewAt = new Date();
      // Handed straight over from TODO: the work clearly began, even though
      // nobody pressed "start".
      task.startedAt = task.startedAt ?? task.submittedForReviewAt;
      task.updatedById = currentUser.id;

      const savedTask = await manager.getRepository(Task).save(task);

      await this.writeActivity(manager, {
        companyId,
        taskId,
        userId: currentUser.id,
        action: TaskActivityAction.TASK_SUBMITTED_FOR_REVIEW,
        metadata: {
          fromStatus,
          toStatus: savedTask.status,
          approverId: savedTask.approverId,
        },
      });

      return savedTask;
    });

    await this.notifyTaskSubmittedForReview({ task, currentUser });

    return this.findOne(companyId, taskId);
  }

  async approve(
    companyId: string,
    taskId: string,
    currentUser: RequestUser,
  ): Promise<Task> {
    if (await this.hasSteps(taskId)) {
      return this.approveStep(companyId, taskId, currentUser);
    }

    const task = await this.dataSource.transaction(async (manager) => {
      const task = await this.lockTask(manager, companyId, taskId);

      this.assertActor(
        task.approverId,
        currentUser,
        'Only the approver of this task can approve it',
      );

      this.assertTransition(task.status, [TaskStatus.IN_REVIEW], 'approve');

      const now = new Date();
      const fromStatus = task.status;

      task.status = TaskStatus.DONE;
      task.reviewedAt = now;
      // The waiting clock stops here; the dashboard only ages open reviews.
      task.submittedForReviewAt = null;
      // Same field the status endpoint maintains, so "completed today" and the
      // rest of the task metrics keep counting approvals as completions.
      task.completedAt = now;
      task.updatedById = currentUser.id;

      const savedTask = await manager.getRepository(Task).save(task);

      await this.writeActivity(manager, {
        companyId,
        taskId,
        userId: currentUser.id,
        action: TaskActivityAction.TASK_APPROVED,
        metadata: {
          fromStatus,
          toStatus: savedTask.status,
          approverId: savedTask.approverId,
        },
      });

      return savedTask;
    });

    await this.notifyTaskApproved({ task, currentUser });

    return this.findOne(companyId, taskId);
  }

  /**
   * Sent back one step, to the same person, with a note. Never back to the
   * start of the chain — nobody should be punished for someone else's change.
   */
  async requestChanges(
    companyId: string,
    taskId: string,
    dto: RequestTaskChangesDto,
    currentUser: RequestUser,
  ): Promise<Task> {
    if (await this.hasSteps(taskId)) {
      return this.requestStepChanges(companyId, taskId, dto, currentUser);
    }

    const result = await this.dataSource.transaction(async (manager) => {
      const task = await this.lockTask(manager, companyId, taskId);

      this.assertActor(
        task.approverId,
        currentUser,
        'Only the approver of this task can request changes on it',
      );

      this.assertTransition(
        task.status,
        [TaskStatus.IN_REVIEW],
        'request-changes',
      );

      const note = dto.note?.trim();

      if (!note) {
        throw new UnprocessableEntityException({
          statusCode: 422,
          error: 'Unprocessable Entity',
          code: TaskApprovalErrorCode.REVIEW_NOTE_REQUIRED,
          message: 'Say what needs changing: a note is required.',
        });
      }

      const fromStatus = task.status;

      task.status = TaskStatus.IN_PROGRESS;
      task.reviewedAt = new Date();
      task.reviewNote = note;
      task.submittedForReviewAt = null;
      task.updatedById = currentUser.id;

      const savedTask = await manager.getRepository(Task).save(task);

      await this.writeActivity(manager, {
        companyId,
        taskId,
        userId: currentUser.id,
        action: TaskActivityAction.TASK_CHANGES_REQUESTED,
        metadata: {
          fromStatus,
          toStatus: savedTask.status,
          approverId: savedTask.approverId,
          note,
        },
      });

      return { savedTask, note };
    });

    await this.notifyTaskChangesRequested({
      task: result.savedTask,
      note: result.note,
      currentUser,
    });

    return this.findOne(companyId, taskId);
  }

  /** Everything sitting on the caller, oldest submission first. */
  async findApprovalQueue(
    companyId: string,
    query: ApprovalQueueQueryDto,
    currentUser: RequestUser,
  ) {
    const limit = query.limit ?? 25;
    const offset = query.offset ?? 0;

    const qb = this.tasksRepository
      .createQueryBuilder('task')
      .where('task.companyId = :companyId', { companyId })
      .andWhere('task.status = :inReview', { inReview: TaskStatus.IN_REVIEW })
      .andWhere('task.approverId = :approverId', {
        approverId: currentUser.id,
      });

    this.selectTaskPeople(qb);

    qb.orderBy('task.submittedForReviewAt', 'ASC', 'NULLS LAST')
      .addOrderBy('task.createdAt', 'ASC')
      .take(limit)
      .skip(offset);

    const [items, total] = await qb.getManyAndCount();

    return {
      items: items.map((task) => this.sortSteps(task)),
      total,
      limit,
      offset,
    };
  }

  /**
   * The same queue, across every client the caller works on. The client's name
   * rides along on each row so the list can say which account a task belongs
   * to without a second request per row.
   */
  async findApprovalQueueAcrossCompanies(
    query: ApprovalQueueQueryDto,
    currentUser: RequestUser,
  ) {
    const limit = query.limit ?? 25;
    const offset = query.offset ?? 0;

    const memberships =
      await this.membershipsService.findActiveMembershipsForUser(
        currentUser.id,
      );

    const companyIds = [
      ...new Set(memberships.map((membership) => membership.companyId)),
    ];

    if (companyIds.length === 0) {
      return { items: [], total: 0, limit, offset };
    }

    const qb = this.tasksRepository
      .createQueryBuilder('task')
      .where('task.companyId IN (:...companyIds)', { companyIds })
      .andWhere('task.status = :inReview', { inReview: TaskStatus.IN_REVIEW })
      .andWhere('task.approverId = :approverId', {
        approverId: currentUser.id,
      });

    this.selectTaskPeople(qb);

    qb.leftJoin('task.company', 'company').addSelect([
      'company.id',
      'company.name',
    ]);

    qb.orderBy('task.submittedForReviewAt', 'ASC', 'NULLS LAST')
      .addOrderBy('task.createdAt', 'ASC')
      .take(limit)
      .skip(offset);

    const [items, total] = await qb.getManyAndCount();

    return {
      items: items.map((task) => this.sortSteps(task)),
      total,
      limit,
      offset,
    };
  }

  /**
   * The same lookup the create path uses, exposed so the frontend can pre-fill
   * its approver picker with the matrix's answer instead of guessing.
   */
  async resolveApprover(companyId: string, query: ResolveApproverQueryDto) {
    const taskTypes =
      query.taskTypes ??
      (query.taskType
        ? this.taskTypeSelection({ taskType: query.taskType }).taskTypes
        : []);

    if (taskTypes.length === 0) {
      throw new BadRequestException('taskTypes is required');
    }

    return this.approverResolver.resolve(companyId, taskTypes);
  }

  /**
   * Issues a draft: from here on it is a task like any other — it shows in
   * lists and queues, and the assignee is told.
   */
  async publishDraft(
    companyId: string,
    taskId: string,
    currentUser: RequestUser,
  ): Promise<Task> {
    const task = await this.dataSource.transaction(async (manager) => {
      const task = await this.lockTask(manager, companyId, taskId);

      if (!this.canSeeTask(task, currentUser)) {
        throw new NotFoundException('Task not found');
      }

      if (!task.isDraft) {
        throw new ConflictException({
          statusCode: 409,
          error: 'Conflict',
          code: TaskApprovalErrorCode.NOT_A_DRAFT,
          message: 'This task has already been published',
        });
      }

      task.isDraft = false;
      task.updatedById = currentUser.id;

      // Publishing starts the flow: the first step becomes somebody's turn.
      const steps = await this.loadSteps(manager, task.id);
      const reached =
        steps.length > 0 ? await this.reachNextStep(manager, steps) : null;

      if (steps.length > 0) {
        this.mirrorCurrentStep(task, steps);
      } else if (!task.approverId) {
        // The types may only have been filled in while it was a draft, so
        // the matrix gets a second chance to name an approver.
        task.approverId = await this.approverResolver.resolveApproverId(
          companyId,
          task.taskTypes,
        );
      }

      const savedTask = await manager.getRepository(Task).save(task);

      await this.writeActivity(manager, {
        companyId,
        taskId,
        userId: currentUser.id,
        action: TaskActivityAction.DRAFT_PUBLISHED,
        metadata: {
          approverId: savedTask.approverId,
          assignedToId: savedTask.assignedToId,
        },
      });

      return { savedTask, reached, stepCount: steps.length };
    });

    if (task.reached) {
      await this.notifyStepReady(
        task.savedTask,
        task.reached,
        task.stepCount,
        currentUser,
      );
    } else if (task.stepCount === 0) {
      await this.notifyTaskAssigned({ task: task.savedTask, currentUser });
    }

    return this.findOne(companyId, taskId);
  }

  /**
   * Throws a draft away. Only drafts: an issued task has a history other
   * people relied on, and is cancelled instead.
   */
  async deleteDraft(
    companyId: string,
    taskId: string,
    currentUser: RequestUser,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const task = await this.lockTask(manager, companyId, taskId);

      if (!this.canSeeTask(task, currentUser)) {
        throw new NotFoundException('Task not found');
      }

      if (!task.isDraft) {
        throw new ConflictException({
          statusCode: 409,
          error: 'Conflict',
          code: TaskApprovalErrorCode.NOT_A_DRAFT,
          message:
            'Only a draft can be deleted. Cancel an issued task instead.',
        });
      }

      await this.attachmentsService.removeAllFor(
        manager,
        AttachmentEntityType.TASK,
        task.id,
      );

      await manager.getRepository(Task).remove(task);
    });
  }

  async addComment(
    companyId: string,
    taskId: string,
    dto: CreateTaskCommentDto,
    currentUser: RequestUser,
  ): Promise<TaskComment> {
    const task = await this.findOne(companyId, taskId);

    const savedComment = await this.dataSource.transaction(async (manager) => {
      const commentRepository = manager.getRepository(TaskComment);
      const activityRepository = manager.getRepository(TaskActivityLog);

      const comment = commentRepository.create({
        companyId,
        taskId,
        userId: currentUser.id,
        comment: dto.comment.trim(),
      });

      const savedComment = await commentRepository.save(comment);

      const activity = activityRepository.create({
        companyId,
        taskId,
        userId: currentUser.id,
        action: TaskActivityAction.COMMENTED,
        metadata: {
          commentId: savedComment.id,
        },
      });

      await activityRepository.save(activity);

      return savedComment;
    });

    await this.notifyTaskCommented({
      task,
      commentId: savedComment.id,
      currentUser,
    });

    return savedComment;
  }

  async findComments(
    companyId: string,
    taskId: string,
  ): Promise<TaskComment[]> {
    await this.findOne(companyId, taskId);

    return this.taskCommentsRepository.find({
      where: {
        companyId,
        taskId,
      },
      order: {
        createdAt: 'ASC',
      },
    });
  }

  async findActivityLogs(
    companyId: string,
    taskId: string,
  ): Promise<TaskActivityLog[]> {
    await this.findOne(companyId, taskId);

    return this.taskActivityLogsRepository.find({
      where: {
        companyId,
        taskId,
      },
      order: {
        createdAt: 'ASC',
      },
    });
  }

  /**
   * Every person must be an active member of this client, and nobody may be
   * on the list twice in the same role. Same person in two roles is fine —
   * a small team's art director may also be the designer.
   */
  private async validateAssignees(
    companyId: string,
    assignees: TaskAssigneeInputDto[] | undefined,
  ): Promise<TaskAssigneeInputDto[]> {
    if (!assignees || assignees.length === 0) {
      return [];
    }

    const seen = new Set<string>();

    for (const assignee of assignees) {
      const key = `${assignee.userId}:${assignee.role}`;

      if (seen.has(key)) {
        throw new BadRequestException({
          statusCode: 400,
          error: 'Bad Request',
          code: TaskApprovalErrorCode.DUPLICATE_ASSIGNEE,
          message: 'The same person is listed twice in the same role',
          userId: assignee.userId,
          role: assignee.role,
        });
      }

      seen.add(key);
    }

    const people = new Set([
      ...assignees.map((a) => a.userId),
      ...assignees.flatMap((a) => (a.approverId ? [a.approverId] : [])),
    ]);

    for (const userId of people) {
      const isMember = await this.membershipsService.existsActiveMembership(
        userId,
        companyId,
      );

      if (!isMember) {
        throw new UnprocessableEntityException({
          statusCode: 422,
          error: 'Unprocessable Entity',
          code: TaskApprovalErrorCode.ASSIGNEE_NOT_A_MEMBER,
          message:
            'Everybody on a task, and every step approver, must be an active member of this client',
          userId,
        });
      }
    }

    return assignees;
  }

  /**
   * Writes steps in the order given, numbered from `firstStepNumber`. With
   * `reachFirst`, the first of them becomes somebody's turn right away.
   */
  private async saveAssignees(
    manager: EntityManager,
    input: {
      companyId: string;
      taskId: string;
      assignees: TaskAssigneeInputDto[];
      assignedById: string;
      firstStepNumber: number;
      reachFirst: boolean;
    },
  ): Promise<TaskAssignee[]> {
    if (input.assignees.length === 0) {
      return [];
    }

    const repository = manager.getRepository(TaskAssignee);
    const now = new Date();

    return repository.save(
      input.assignees.map((assignee, index) =>
        repository.create({
          companyId: input.companyId,
          taskId: input.taskId,
          userId: assignee.userId,
          role: assignee.role,
          approverId: assignee.approverId ?? null,
          stepOrder: input.firstStepNumber + index,
          status:
            input.reachFirst && index === 0
              ? TaskStepStatus.TODO
              : TaskStepStatus.PENDING,
          reachedAt: input.reachFirst && index === 0 ? now : null,
          assignedById: input.assignedById,
        }),
      ),
    );
  }

  /**
   * Brings the flow in line with the list sent. Steps somebody has already
   * started or finished are history and cannot change; only the steps still
   * ahead are replaced. Returns the step that became somebody's turn because
   * of the edit, if any — that person is the one to tell.
   */
  private async replaceSteps(
    manager: EntityManager,
    input: {
      task: Task;
      assignees: TaskAssigneeInputDto[];
      currentUser: RequestUser;
    },
  ): Promise<TaskAssignee | null> {
    const repository = manager.getRepository(TaskAssignee);
    const current = await this.loadSteps(manager, input.task.id);

    const sameStep = (
      step: TaskAssignee,
      wanted: TaskAssigneeInputDto | undefined,
    ) =>
      Boolean(wanted) &&
      step.userId === wanted?.userId &&
      step.role === wanted?.role &&
      step.approverId === (wanted?.approverId ?? null);

    const locked = current.filter((step) =>
      [
        TaskStepStatus.IN_PROGRESS,
        TaskStepStatus.IN_REVIEW,
        TaskStepStatus.DONE,
      ].includes(step.status),
    );

    locked.forEach((step, index) => {
      if (!sameStep(step, input.assignees[index])) {
        throw new ConflictException({
          statusCode: 409,
          error: 'Conflict',
          code: TaskApprovalErrorCode.STEP_FLOW_STARTED,
          message:
            'Steps that have started cannot be changed or reordered. Keep them first, as they are, and change only the steps still ahead.',
          lockedSteps: locked.map((lockedStep) => ({
            stepOrder: lockedStep.stepOrder,
            userId: lockedStep.userId,
            role: lockedStep.role,
            approverId: lockedStep.approverId,
          })),
        });
      }
    });

    const oldTail = current.slice(locked.length);
    const newTail = input.assignees.slice(locked.length);

    if (
      oldTail.length === newTail.length &&
      oldTail.every((step, index) => sameStep(step, newTail[index]))
    ) {
      return null;
    }

    // If the person whose turn it already was is still first in line, they
    // keep their turn — and are not told about it a second time.
    const wasWaiting = oldTail.find(
      (step) => step.status === TaskStepStatus.TODO,
    );
    const keepsTurn = Boolean(
      wasWaiting && newTail[0] && sameStep(wasWaiting, newTail[0]),
    );

    if (oldTail.length > 0) {
      await repository.remove(oldTail);
    }

    const flowIsOpen =
      !input.task.isDraft &&
      input.task.status !== TaskStatus.CANCELED &&
      !locked.some((step) => step.status !== TaskStepStatus.DONE);

    const saved = await this.saveAssignees(manager, {
      companyId: input.task.companyId,
      taskId: input.task.id,
      assignees: newTail,
      assignedById: input.currentUser.id,
      firstStepNumber: locked.length + 1,
      reachFirst: flowIsOpen,
    });

    if (keepsTurn && saved[0] && wasWaiting) {
      saved[0].reachedAt = wasWaiting.reachedAt;
      await repository.save(saved[0]);
    }

    const keyOf = (a: { userId: string; role: TaskAssigneeRole }) =>
      `${a.userId}:${a.role}`;
    const before = new Set(oldTail.map(keyOf));
    const after = new Set(newTail.map(keyOf));

    await this.writeActivity(manager, {
      companyId: input.task.companyId,
      taskId: input.task.id,
      userId: input.currentUser.id,
      action: TaskActivityAction.ASSIGNEES_CHANGED,
      metadata: {
        added: newTail
          .filter((a) => !before.has(keyOf(a)))
          .map((a) => ({ userId: a.userId, role: a.role })),
        removed: oldTail
          .filter((a) => !after.has(keyOf(a)))
          .map((a) => ({ userId: a.userId, role: a.role })),
        steps: input.assignees.map((a, index) => ({
          stepOrder: index + 1,
          userId: a.userId,
          role: a.role,
          approverId: a.approverId ?? null,
        })),
      },
    });

    return flowIsOpen && !keepsTurn ? (saved[0] ?? null) : null;
  }

  private async notifyTaskAssigned(input: {
    task: Task;
    currentUser: RequestUser;
    previousAssignedToId?: string | null;
  }): Promise<void> {
    const { task, currentUser, previousAssignedToId } = input;

    if (!task.assignedToId) {
      return;
    }

    if (task.assignedToId === currentUser.id) {
      return;
    }

    if (
      previousAssignedToId !== undefined &&
      previousAssignedToId === task.assignedToId
    ) {
      return;
    }

    try {
      await this.notificationsService.create({
        companyId: task.companyId,
        recipientUserId: task.assignedToId,
        type: NotificationType.TASK_ASSIGNED,
        title: 'New task assigned',
        message: `You have been assigned a task: ${task.title}`,
        entityType: NotificationEntityType.TASK,
        entityId: task.id,
        metadata: {
          taskTypes: task.taskTypes,
          customTaskType: task.customTaskType,
          priority: task.priority,
          dueDate: task.dueDate,
          relatedEntityType: task.relatedEntityType,
          relatedEntityId: task.relatedEntityId,
        },
      });
    } catch (error) {
      this.logger.error(
        'Failed to create TASK_ASSIGNED notification',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private async notifyTaskStatusChanged(input: {
    task: Task;
    currentUser: RequestUser;
  }): Promise<void> {
    const { task, currentUser } = input;

    if (!task.assignedToId) {
      return;
    }

    if (task.assignedToId === currentUser.id) {
      return;
    }

    try {
      await this.notificationsService.create({
        companyId: task.companyId,
        recipientUserId: task.assignedToId,
        type: NotificationType.TASK_STATUS_CHANGED,
        title: 'Task status updated',
        message: `Task "${task.title}" changed to ${task.status}`,
        entityType: NotificationEntityType.TASK,
        entityId: task.id,
        metadata: {
          status: task.status,
          priority: task.priority,
          dueDate: task.dueDate,
        },
      });
    } catch (error) {
      this.logger.error(
        'Failed to create TASK_STATUS_CHANGED notification',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private async notifyTaskCommented(input: {
    task: Task;
    commentId: string;
    currentUser: RequestUser;
  }): Promise<void> {
    const { task, commentId, currentUser } = input;

    if (!task.assignedToId) {
      return;
    }

    if (task.assignedToId === currentUser.id) {
      return;
    }

    try {
      await this.notificationsService.create({
        companyId: task.companyId,
        recipientUserId: task.assignedToId,
        type: NotificationType.TASK_COMMENTED,
        title: 'New comment on task',
        message: `A new comment was added to task: ${task.title}`,
        entityType: NotificationEntityType.TASK,
        entityId: task.id,
        metadata: {
          commentId,
        },
      });
    } catch (error) {
      this.logger.error(
        'Failed to create TASK_COMMENTED notification',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private async notifyTaskSubmittedForReview(input: {
    task: Task;
    currentUser: RequestUser;
  }): Promise<void> {
    const { task, currentUser } = input;

    if (!task.approverId || task.approverId === currentUser.id) {
      return;
    }

    try {
      await this.notificationsService.create({
        companyId: task.companyId,
        recipientUserId: task.approverId,
        type: NotificationType.TASK_SUBMITTED_FOR_REVIEW,
        title: 'Task waiting for your review',
        message: `${currentUser.fullName} submitted "${task.title}" for your review`,
        entityType: NotificationEntityType.TASK,
        entityId: task.id,
        metadata: {
          submittedForReviewAt: task.submittedForReviewAt,
          assignedToId: task.assignedToId,
          priority: task.priority,
          dueDate: task.dueDate,
        },
      });
    } catch (error) {
      this.logger.error(
        'Failed to create TASK_SUBMITTED_FOR_REVIEW notification',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private async notifyTaskApproved(input: {
    task: Task;
    currentUser: RequestUser;
  }): Promise<void> {
    const { task, currentUser } = input;

    if (!task.assignedToId || task.assignedToId === currentUser.id) {
      return;
    }

    try {
      await this.notificationsService.create({
        companyId: task.companyId,
        recipientUserId: task.assignedToId,
        type: NotificationType.TASK_APPROVED,
        title: 'Task approved',
        message: `${currentUser.fullName} approved "${task.title}"`,
        entityType: NotificationEntityType.TASK,
        entityId: task.id,
        metadata: {
          approverId: task.approverId,
          reviewedAt: task.reviewedAt,
        },
      });
    } catch (error) {
      this.logger.error(
        'Failed to create TASK_APPROVED notification',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private async notifyTaskChangesRequested(input: {
    task: Task;
    note: string;
    currentUser: RequestUser;
  }): Promise<void> {
    const { task, note, currentUser } = input;

    if (!task.assignedToId || task.assignedToId === currentUser.id) {
      return;
    }

    try {
      await this.notificationsService.create({
        companyId: task.companyId,
        recipientUserId: task.assignedToId,
        type: NotificationType.TASK_CHANGES_REQUESTED,
        title: 'Changes requested on your task',
        message: `${currentUser.fullName} requested changes on "${task.title}": ${note}`,
        entityType: NotificationEntityType.TASK,
        entityId: task.id,
        metadata: {
          approverId: task.approverId,
          note,
          reviewedAt: task.reviewedAt,
        },
      });
    } catch (error) {
      this.logger.error(
        'Failed to create TASK_CHANGES_REQUESTED notification',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /**
   * How far a post's internal chain has got.
   *
   * `total` counts the stages that still matter — a cancelled stage is not
   * one of them — so `done + open.length === total` and a progress bar made
   * of these two numbers can actually reach the end.
   */
  async findPostStages(companyId: string, postId: string) {
    const tasks = await this.tasksRepository.find({
      where: {
        companyId,
        relatedEntityType: TaskRelatedEntityType.POST,
        relatedEntityId: postId,
        sequence: Not(IsNull()),
        // A draft stage has not been issued; it is nobody's work yet.
        isDraft: false,
      },
      order: {
        sequence: 'ASC',
      },
    });

    const live = tasks.filter((task) => task.status !== TaskStatus.CANCELED);

    const open = live.filter((task) => task.status !== TaskStatus.DONE);

    return {
      total: live.length,
      done: live.length - open.length,
      open: open.map((task) => ({
        taskId: task.id,
        title: task.title,
        sequence: task.sequence,
        status: task.status,
      })),
    };
  }

  /**
   * Nobody hands over stage two while stage one is still being written.
   * Starting the work is not blocked — only submitting it for review is.
   */
  private async assertPreviousStagesClosed(
    manager: EntityManager,
    task: Task,
  ): Promise<void> {
    if (
      task.sequence === null ||
      task.relatedEntityType !== TaskRelatedEntityType.POST ||
      !task.relatedEntityId
    ) {
      return;
    }

    const blocking = await manager.getRepository(Task).find({
      where: {
        companyId: task.companyId,
        relatedEntityType: TaskRelatedEntityType.POST,
        relatedEntityId: task.relatedEntityId,
        sequence: LessThan(task.sequence),
        status: Not(In([TaskStatus.DONE, TaskStatus.CANCELED])),
        isDraft: false,
      },
      order: {
        sequence: 'ASC',
      },
    });

    if (blocking.length === 0) {
      return;
    }

    throw new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      code: TaskApprovalErrorCode.PREVIOUS_STAGE_OPEN,
      message: `An earlier stage on this post is still open: ${blocking
        .map((earlier) => earlier.title)
        .join(', ')}`,
      from: task.status,
      action: 'submit-for-review',
      openTaskIds: blocking.map((earlier) => earlier.id),
    });
  }

  /**
   * A stage number belongs to one task per post. Two tasks claiming stage 2
   * would make "the previous stage" meaningless.
   */
  private async assertSequenceIsFree(
    repository: Repository<Task>,
    input: {
      companyId: string;
      relatedEntityType: TaskRelatedEntityType | null;
      relatedEntityId: string | null;
      sequence: number | null;
    },
    excludeTaskId?: string,
  ): Promise<void> {
    if (input.sequence === null || input.sequence === undefined) {
      return;
    }

    if (
      input.relatedEntityType !== TaskRelatedEntityType.POST ||
      !input.relatedEntityId
    ) {
      throw new UnprocessableEntityException({
        statusCode: 422,
        error: 'Unprocessable Entity',
        code: TaskApprovalErrorCode.SEQUENCE_NEEDS_POST,
        message:
          'A stage number only means something on a task linked to a post',
      });
    }

    const clash = await repository.findOne({
      where: {
        companyId: input.companyId,
        relatedEntityType: TaskRelatedEntityType.POST,
        relatedEntityId: input.relatedEntityId,
        sequence: input.sequence,
        ...(excludeTaskId ? { id: Not(excludeTaskId) } : {}),
      },
    });

    if (!clash) {
      return;
    }

    throw new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      code: TaskApprovalErrorCode.SEQUENCE_TAKEN,
      message: `Stage ${input.sequence} on this post is already taken by "${clash.title}"`,
      sequence: input.sequence,
      taskId: clash.id,
    });
  }

  /**
   * Tells the people supervising this kind of work that somebody has started
   * on it. Supervisors come from the matrix (TO_SUPERVISE on the task's
   * areas); a client with nobody in that column falls back to the approver,
   * who is the next person to see the work anyway.
   */
  private async notifyTaskStarted(input: {
    task: Task;
    currentUser: RequestUser;
  }): Promise<void> {
    const { task, currentUser } = input;

    try {
      const supervisors = await this.approverResolver.resolveSupervisorIds(
        task.companyId,
        task.taskTypes,
      );

      const recipients = (
        supervisors.length > 0
          ? supervisors
          : task.approverId
            ? [task.approverId]
            : []
      ).filter((userId) => userId !== currentUser.id);

      if (recipients.length === 0) {
        return;
      }

      await this.notificationsService.createMany(
        [...new Set(recipients)].map((recipientUserId) => ({
          companyId: task.companyId,
          recipientUserId,
          type: NotificationType.TASK_STARTED,
          title: 'Work has started',
          message: `${currentUser.fullName} started working on "${task.title}"`,
          entityType: NotificationEntityType.TASK,
          entityId: task.id,
          metadata: {
            startedAt: task.startedAt,
            startedById: currentUser.id,
            assignedToId: task.assignedToId,
            taskTypes: task.taskTypes,
            notifiedAs:
              supervisors.length > 0 ? 'SUPERVISOR' : 'APPROVER_FALLBACK',
          },
        })),
      );
    } catch (error) {
      this.logger.error(
        'Failed to create TASK_STARTED notification',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /**
   * Turns whatever the client sent — `taskTypes`, the old single `taskType`,
   * `customTaskType` on its own — into the stored pair, starting from what
   * the task already has. OTHER needs its wording; anything but OTHER drops it.
   */
  private taskTypeSelection(
    dto: { taskTypes?: TaskType[]; customTaskType?: string; taskType?: string },
    current: TaskTypeSelection = { taskTypes: [], customTaskType: null },
  ): TaskTypeSelection {
    let taskTypes = current.taskTypes;
    let customTaskType = current.customTaskType;

    if (dto.taskTypes !== undefined) {
      taskTypes = [...new Set(dto.taskTypes)];
    } else if (dto.taskType !== undefined) {
      const legacy = selectionFromLegacyTaskType(dto.taskType);

      if (!legacy) {
        throw new UnprocessableEntityException({
          statusCode: 422,
          error: 'Unprocessable Entity',
          code: TaskApprovalErrorCode.UNKNOWN_TASK_TYPE,
          message: `Unknown task type "${dto.taskType}". Send taskTypes instead.`,
        });
      }

      taskTypes = legacy.taskTypes;
      customTaskType = legacy.customTaskType ?? customTaskType;
    }

    if (dto.customTaskType !== undefined) {
      customTaskType = dto.customTaskType;
    }

    if (!taskTypes.includes(TaskType.OTHER)) {
      return { taskTypes, customTaskType: null };
    }

    const wording = customTaskType?.trim();

    if (!wording) {
      throw new UnprocessableEntityException({
        statusCode: 422,
        error: 'Unprocessable Entity',
        code: TaskApprovalErrorCode.CUSTOM_TASK_TYPE_REQUIRED,
        message:
          'Say what the other type of work is: customTaskType is required with OTHER',
      });
    }

    return { taskTypes, customTaskType: wording };
  }

  /** Everybody sees issued tasks; only the author, or an admin, sees a draft. */
  private canSeeTask(task: Task, currentUser: RequestUser): boolean {
    return (
      !task.isDraft ||
      task.createdById === currentUser.id ||
      this.isAdmin(currentUser)
    );
  }

  /**
   * A draft has not been issued, so it cannot move. To anybody who may not
   * see it, it does not exist.
   */
  private assertNotDraft(task: Task, currentUser: RequestUser): void {
    if (!task.isDraft) {
      return;
    }

    if (!this.canSeeTask(task, currentUser)) {
      throw new NotFoundException('Task not found');
    }

    throw new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      code: TaskApprovalErrorCode.TASK_IS_DRAFT,
      message: 'Publish the draft before working on it',
    });
  }

  // ------------------------------------------------------------ step flow

  private async hasSteps(taskId: string): Promise<boolean> {
    return (
      (await this.dataSource
        .getRepository(TaskAssignee)
        .count({ where: { taskId } })) > 0
    );
  }

  private loadSteps(
    manager: EntityManager,
    taskId: string,
  ): Promise<TaskAssignee[]> {
    return manager.getRepository(TaskAssignee).find({
      where: { taskId },
      order: { stepOrder: 'ASC' },
    });
  }

  /** The one step that is somebody's turn right now, if any. */
  private currentStep(steps: TaskAssignee[]): TaskAssignee | undefined {
    return steps.find((step) =>
      [
        TaskStepStatus.TODO,
        TaskStepStatus.IN_PROGRESS,
        TaskStepStatus.IN_REVIEW,
      ].includes(step.status),
    );
  }

  /**
   * The task's own fields always describe the live step: who is working on
   * it, who must approve it, its status, and the review clock. That is what
   * keeps My tasks, the approval queues, the ageing reminders and the
   * dashboards working on a flow without knowing about steps.
   */
  private mirrorCurrentStep(task: Task, steps: TaskAssignee[]): void {
    const live = this.currentStep(steps);

    if (live) {
      task.assignedToId = live.userId;
      task.approverId = live.approverId;
      task.status = {
        [TaskStepStatus.TODO]: TaskStatus.TODO,
        [TaskStepStatus.IN_PROGRESS]: TaskStatus.IN_PROGRESS,
        [TaskStepStatus.IN_REVIEW]: TaskStatus.IN_REVIEW,
      }[live.status as TaskStepStatus.TODO];
      task.submittedForReviewAt =
        live.status === TaskStepStatus.IN_REVIEW ? live.submittedAt : null;
      task.completedAt = null;

      return;
    }

    if (
      steps.length > 0 &&
      steps.every((s) => s.status === TaskStepStatus.DONE)
    ) {
      task.status = TaskStatus.DONE;
      task.submittedForReviewAt = null;
      task.completedAt = task.completedAt ?? new Date();
    }
  }

  /** Makes the next waiting step somebody's turn. Null when none is left. */
  private async reachNextStep(
    manager: EntityManager,
    steps: TaskAssignee[],
  ): Promise<TaskAssignee | null> {
    if (this.currentStep(steps)) {
      return null;
    }

    const next = steps.find((step) => step.status === TaskStepStatus.PENDING);

    if (!next) {
      return null;
    }

    next.status = TaskStepStatus.TODO;
    next.reachedAt = new Date();

    return manager.getRepository(TaskAssignee).save(next);
  }

  private requireLiveStep(
    task: Task,
    steps: TaskAssignee[],
    action: string,
    allowed: TaskStepStatus[],
  ): TaskAssignee {
    const live = this.currentStep(steps);

    if (
      task.status !== TaskStatus.CANCELED &&
      live &&
      allowed.includes(live.status)
    ) {
      return live;
    }

    throw new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      code: TaskApprovalErrorCode.INVALID_TRANSITION,
      message: live
        ? `Step ${live.stepOrder} is ${live.status} and cannot take the action ${action}`
        : 'This task has no open step',
      from: live?.status ?? task.status,
      action,
      stepOrder: live?.stepOrder ?? null,
    });
  }

  private assertStepOwner(
    ownerId: string | null,
    currentUser: RequestUser,
    message: string,
  ): void {
    if (this.isAdmin(currentUser) || ownerId === currentUser.id) {
      return;
    }

    throw new ForbiddenException({
      statusCode: 403,
      error: 'Forbidden',
      code: TaskApprovalErrorCode.NOT_YOUR_STEP,
      message,
    });
  }

  private stepMetadata(step: TaskAssignee): Record<string, unknown> {
    return {
      stepId: step.id,
      stepOrder: step.stepOrder,
      stepUserId: step.userId,
      role: step.role,
      approverId: step.approverId,
    };
  }

  /**
   * "Start" in a flow: the live step's person begins, and only their clock
   * starts. Any status other than IN_PROGRESS (and CANCELED, handled before
   * this) is refused — in a flow, status follows the steps.
   */
  private async startStep(
    companyId: string,
    taskId: string,
    dto: UpdateTaskStatusDto,
    currentUser: RequestUser,
  ) {
    if (dto.status !== TaskStatus.IN_PROGRESS) {
      throw new ConflictException({
        statusCode: 409,
        error: 'Conflict',
        code: TaskApprovalErrorCode.STEP_FLOW_ONLY,
        message:
          'This task runs as a flow of steps: start your step, submit it, or cancel the task.',
        to: dto.status,
      });
    }

    const result = await this.dataSource.transaction(async (manager) => {
      const task = await this.lockTask(manager, companyId, taskId);

      this.assertNotDraft(task, currentUser);

      const steps = await this.loadSteps(manager, taskId);
      const step = this.requireLiveStep(task, steps, 'start', [
        TaskStepStatus.TODO,
      ]);

      this.assertStepOwner(
        step.userId,
        currentUser,
        `It is not your turn: step ${step.stepOrder} belongs to somebody else`,
      );

      const now = new Date();
      const firstStart = step.startedAt === null;

      step.status = TaskStepStatus.IN_PROGRESS;
      step.startedAt = step.startedAt ?? now;
      await manager.getRepository(TaskAssignee).save(step);

      const fromStatus = task.status;

      this.mirrorCurrentStep(task, steps);
      task.startedAt = task.startedAt ?? now;
      task.updatedById = currentUser.id;

      const savedTask = await manager.getRepository(Task).save(task);

      const activityRepository = manager.getRepository(TaskActivityLog);
      const activityLog = await activityRepository.save(
        activityRepository.create({
          companyId,
          taskId,
          userId: currentUser.id,
          action: TaskActivityAction.STATUS_CHANGED,
          metadata: {
            fromStatus,
            toStatus: savedTask.status,
            note: this.cleanOptionalString(dto.note),
            ...this.stepMetadata(step),
          },
        }),
      );

      return { savedTask, activityLog, firstStart };
    });

    if (result.firstStart) {
      await this.notifyTaskStarted({ task: result.savedTask, currentUser });
    }

    return {
      task: await this.findOne(companyId, taskId),
      activityLog: result.activityLog,
    };
  }

  /**
   * The live step's person hands it over: to its approver if it has one,
   * otherwise straight to the next step.
   */
  private async submitStep(
    companyId: string,
    taskId: string,
    currentUser: RequestUser,
  ): Promise<Task> {
    const result = await this.dataSource.transaction(async (manager) => {
      const task = await this.lockTask(manager, companyId, taskId);

      this.assertNotDraft(task, currentUser);

      const steps = await this.loadSteps(manager, taskId);
      const step = this.requireLiveStep(task, steps, 'submit-for-review', [
        TaskStepStatus.TODO,
        TaskStepStatus.IN_PROGRESS,
      ]);

      this.assertStepOwner(
        step.userId,
        currentUser,
        `It is not your turn: step ${step.stepOrder} belongs to somebody else`,
      );

      const now = new Date();
      const stepsRepository = manager.getRepository(TaskAssignee);

      step.startedAt = step.startedAt ?? now;
      step.submittedAt = now;
      task.startedAt = task.startedAt ?? now;
      task.updatedById = currentUser.id;

      if (step.approverId) {
        step.status = TaskStepStatus.IN_REVIEW;
        await stepsRepository.save(step);

        this.mirrorCurrentStep(task, steps);
        const savedTask = await manager.getRepository(Task).save(task);

        await this.writeActivity(manager, {
          companyId,
          taskId,
          userId: currentUser.id,
          action: TaskActivityAction.TASK_SUBMITTED_FOR_REVIEW,
          metadata: this.stepMetadata(step),
        });

        return {
          savedTask,
          step,
          next: null,
          finished: false,
          inReview: true,
          stepCount: steps.length,
        };
      }

      step.status = TaskStepStatus.DONE;
      step.completedAt = now;
      await stepsRepository.save(step);

      const next = await this.reachNextStep(manager, steps);

      this.mirrorCurrentStep(task, steps);
      const savedTask = await manager.getRepository(Task).save(task);

      await this.writeActivity(manager, {
        companyId,
        taskId,
        userId: currentUser.id,
        action: TaskActivityAction.STEP_COMPLETED,
        metadata: { ...this.stepMetadata(step), approved: false },
      });

      return {
        savedTask,
        step,
        next,
        finished: savedTask.status === TaskStatus.DONE,
        inReview: false,
        stepCount: steps.length,
      };
    });

    if (result.inReview) {
      await this.notifyTaskSubmittedForReview({
        task: result.savedTask,
        currentUser,
      });
    } else {
      await this.afterStepFinished(result, currentUser);
    }

    return this.findOne(companyId, taskId);
  }

  private async approveStep(
    companyId: string,
    taskId: string,
    currentUser: RequestUser,
  ): Promise<Task> {
    const result = await this.dataSource.transaction(async (manager) => {
      const task = await this.lockTask(manager, companyId, taskId);
      const steps = await this.loadSteps(manager, taskId);
      const step = this.requireLiveStep(task, steps, 'approve', [
        TaskStepStatus.IN_REVIEW,
      ]);

      this.assertStepOwner(
        step.approverId,
        currentUser,
        `Only the approver of step ${step.stepOrder} can approve it`,
      );

      const now = new Date();

      step.status = TaskStepStatus.DONE;
      step.reviewedAt = now;
      step.completedAt = now;
      await manager.getRepository(TaskAssignee).save(step);

      const next = await this.reachNextStep(manager, steps);

      this.mirrorCurrentStep(task, steps);
      task.reviewedAt = now;
      task.updatedById = currentUser.id;
      const savedTask = await manager.getRepository(Task).save(task);

      await this.writeActivity(manager, {
        companyId,
        taskId,
        userId: currentUser.id,
        action: TaskActivityAction.TASK_APPROVED,
        metadata: this.stepMetadata(step),
      });

      return {
        savedTask,
        step,
        next,
        finished: savedTask.status === TaskStatus.DONE,
        stepCount: steps.length,
      };
    });

    if (result.step.userId !== currentUser.id) {
      await this.notifyQuietly({
        companyId: result.savedTask.companyId,
        recipientUserId: result.step.userId,
        type: NotificationType.TASK_APPROVED,
        title: 'Your step was approved',
        message: `${currentUser.fullName} approved your step on "${result.savedTask.title}"`,
        entityId: result.savedTask.id,
        metadata: this.stepMetadata(result.step),
      });
    }

    await this.afterStepFinished(result, currentUser);

    return this.findOne(companyId, taskId);
  }

  /** Back to the same person, on the same step — never back to step one. */
  private async requestStepChanges(
    companyId: string,
    taskId: string,
    dto: RequestTaskChangesDto,
    currentUser: RequestUser,
  ): Promise<Task> {
    const result = await this.dataSource.transaction(async (manager) => {
      const task = await this.lockTask(manager, companyId, taskId);
      const steps = await this.loadSteps(manager, taskId);
      const step = this.requireLiveStep(task, steps, 'request-changes', [
        TaskStepStatus.IN_REVIEW,
      ]);

      this.assertStepOwner(
        step.approverId,
        currentUser,
        `Only the approver of step ${step.stepOrder} can send it back`,
      );

      const note = dto.note?.trim();

      if (!note) {
        throw new UnprocessableEntityException({
          statusCode: 422,
          error: 'Unprocessable Entity',
          code: TaskApprovalErrorCode.REVIEW_NOTE_REQUIRED,
          message: 'Say what needs changing: a note is required.',
        });
      }

      const now = new Date();

      step.status = TaskStepStatus.IN_PROGRESS;
      step.reviewNote = note;
      step.reviewedAt = now;
      step.submittedAt = null;
      await manager.getRepository(TaskAssignee).save(step);

      this.mirrorCurrentStep(task, steps);
      task.reviewNote = note;
      task.reviewedAt = now;
      task.updatedById = currentUser.id;
      const savedTask = await manager.getRepository(Task).save(task);

      await this.writeActivity(manager, {
        companyId,
        taskId,
        userId: currentUser.id,
        action: TaskActivityAction.TASK_CHANGES_REQUESTED,
        metadata: { ...this.stepMetadata(step), note },
      });

      return { savedTask, step, note };
    });

    if (result.step.userId !== currentUser.id) {
      await this.notifyQuietly({
        companyId: result.savedTask.companyId,
        recipientUserId: result.step.userId,
        type: NotificationType.TASK_CHANGES_REQUESTED,
        title: 'Changes requested on your step',
        message: `${currentUser.fullName} requested changes on your step of "${result.savedTask.title}": ${result.note}`,
        entityId: result.savedTask.id,
        metadata: { ...this.stepMetadata(result.step), note: result.note },
      });
    }

    return this.findOne(companyId, taskId);
  }

  /**
   * A step is done: tell the next person it is their turn, or — if that was
   * the last step — tell whoever created the task that the flow is finished.
   */
  private async afterStepFinished(
    result: {
      savedTask: Task;
      next: TaskAssignee | null;
      finished: boolean;
      stepCount: number;
    },
    currentUser: RequestUser,
  ): Promise<void> {
    if (result.next) {
      await this.notifyStepReady(
        result.savedTask,
        result.next,
        result.stepCount,
        currentUser,
      );

      return;
    }

    if (
      result.finished &&
      result.savedTask.createdById &&
      result.savedTask.createdById !== currentUser.id
    ) {
      await this.notifyQuietly({
        companyId: result.savedTask.companyId,
        recipientUserId: result.savedTask.createdById,
        type: NotificationType.TASK_STATUS_CHANGED,
        title: 'Task finished',
        message: `Every step of "${result.savedTask.title}" is done`,
        entityId: result.savedTask.id,
        metadata: { status: result.savedTask.status },
      });
    }
  }

  /**
   * "It's your turn". Only ever sent to the person whose step was just
   * reached — nobody further down the line hears about the task yet.
   */
  private async notifyStepReady(
    task: Task,
    step: TaskAssignee,
    stepCount: number,
    currentUser: RequestUser,
  ): Promise<void> {
    if (step.userId === currentUser.id) {
      return;
    }

    await this.notifyQuietly({
      companyId: task.companyId,
      recipientUserId: step.userId,
      type: NotificationType.TASK_ASSIGNED,
      title: 'Your turn on a task',
      message: `"${task.title}" is ready for you — step ${step.stepOrder} of ${stepCount}, as ${ASSIGNEE_ROLE_LABEL[step.role]}`,
      entityId: task.id,
      metadata: {
        ...this.stepMetadata(step),
        stepCount,
        taskTypes: task.taskTypes,
        priority: task.priority,
        dueDate: task.dueDate,
      },
    });
  }

  private async notifyQuietly(input: {
    companyId: string;
    recipientUserId: string;
    type: NotificationType;
    title: string;
    message: string;
    entityId: string;
    metadata: Record<string, unknown>;
  }): Promise<void> {
    try {
      await this.notificationsService.create({
        ...input,
        entityType: NotificationEntityType.TASK,
      });
    } catch (error) {
      this.logger.error(
        `Failed to create ${input.type} notification`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /** Steps come back in the order they run. */
  private sortSteps<T extends Task>(task: T): T {
    task.assignees?.sort((a, b) => a.stepOrder - b.stepOrder);

    return task;
  }

  /** The two people on a task, on every response that carries a task. */
  private selectTaskPeople(qb: SelectQueryBuilder<Task>): void {
    qb.leftJoin('task.assignedTo', 'assignedTo')
      .addSelect([
        'assignedTo.id',
        'assignedTo.fullName',
        'assignedTo.email',
        'assignedTo.status',
      ])
      .leftJoin('task.approver', 'approver')
      .addSelect([
        'approver.id',
        'approver.fullName',
        'approver.email',
        'approver.status',
      ])
      .leftJoin('task.assignees', 'assignees')
      .addSelect([
        'assignees.id',
        'assignees.userId',
        'assignees.role',
        'assignees.stepOrder',
        'assignees.status',
        'assignees.approverId',
        'assignees.reachedAt',
        'assignees.startedAt',
        'assignees.submittedAt',
        'assignees.reviewedAt',
        'assignees.completedAt',
        'assignees.reviewNote',
        'assignees.assignedById',
        'assignees.createdAt',
      ])
      .leftJoin('assignees.approver', 'stepApprover')
      .addSelect([
        'stepApprover.id',
        'stepApprover.fullName',
        'stepApprover.email',
        'stepApprover.status',
      ])
      .leftJoin('assignees.user', 'assigneeUser')
      .addSelect([
        'assigneeUser.id',
        'assigneeUser.fullName',
        'assigneeUser.email',
        'assigneeUser.status',
      ]);
  }

  /**
   * Reads the row and holds it for the rest of the transaction. Two people
   * acting on the same review at the same moment is the normal case, not the
   * exotic one: the second waits here, re-reads the status and gets a 409
   * instead of silently overwriting the first verdict.
   */
  private async lockTask(
    manager: EntityManager,
    companyId: string,
    taskId: string,
  ): Promise<Task> {
    const task = await manager.getRepository(Task).findOne({
      where: {
        id: taskId,
        companyId,
      },
      lock: { mode: 'pessimistic_write' },
    });

    if (!task) {
      throw new NotFoundException('Task not found');
    }

    return task;
  }

  private async writeActivity(
    manager: EntityManager,
    input: {
      companyId: string;
      taskId: string;
      userId: string;
      action: TaskActivityAction;
      metadata: Record<string, unknown>;
    },
  ): Promise<void> {
    const repository = manager.getRepository(TaskActivityLog);

    await repository.save(repository.create(input));
  }

  /**
   * Agency and super admins act for anybody — the same bypass every other
   * company-scoped action in the platform gives them. The activity log keeps
   * the actor, so "the admin approved instead of Omar" stays visible.
   */
  private isAdmin(currentUser: RequestUser): boolean {
    return (
      currentUser.platformRole === PlatformRole.SUPER_ADMIN ||
      currentUser.platformRole === PlatformRole.AGENCY_ADMIN
    );
  }

  private assertActor(
    ownerId: string | null,
    currentUser: RequestUser,
    message: string,
  ): void {
    if (this.isAdmin(currentUser) || ownerId === currentUser.id) {
      return;
    }

    throw new ForbiddenException(message);
  }

  private assertTransition(
    from: TaskStatus,
    allowed: TaskStatus[],
    action: ReviewAction,
  ): void {
    if (allowed.includes(from)) {
      return;
    }

    throw new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      code: TaskApprovalErrorCode.INVALID_TRANSITION,
      message: `A task in ${from} cannot take the action ${action}`,
      from,
      action,
    });
  }

  /**
   * IN_REVIEW belongs to submit / approve / request-changes. Letting the plain
   * status endpoint move a task in or out of it would push work past an
   * approver with nothing recorded, which is the hole this whole flow closes.
   * Cancelling is the one exception — a dead task should not need a verdict.
   */
  private assertStatusIsNotReviewOwned(from: TaskStatus, to: TaskStatus): void {
    const entering = to === TaskStatus.IN_REVIEW;
    const leaving = from === TaskStatus.IN_REVIEW && to !== TaskStatus.CANCELED;

    if (!entering && !leaving) {
      return;
    }

    throw new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      code: TaskApprovalErrorCode.REVIEW_ACTIONS_ONLY,
      message:
        'IN_REVIEW is managed by the review actions. Use submit-for-review, approve or request-changes.',
      from,
      to,
      actions: ['submit-for-review', 'approve', 'request-changes'],
    });
  }

  private async validateApprover(
    companyId: string,
    approverId?: string,
  ): Promise<void> {
    if (!approverId) {
      return;
    }

    const hasMembership = await this.membershipsService.existsActiveMembership(
      approverId,
      companyId,
    );

    if (!hasMembership) {
      throw new UnprocessableEntityException({
        statusCode: 422,
        error: 'Unprocessable Entity',
        code: TaskApprovalErrorCode.APPROVER_REQUIRED,
        message: 'The approver must be an active member of this company',
      });
    }
  }

  /**
   * Small teams do this on purpose, so it is allowed — but it is worth being
   * able to find later when somebody asks how a task came to be approved by
   * the person who did it.
   */
  private warnIfSelfApproval(
    approverId: string | null,
    assignedToId: string | null,
  ): void {
    if (approverId && approverId === assignedToId) {
      this.logger.warn(
        `Task approver ${approverId} is also the assignee — self-approval is allowed but unreviewed`,
      );
    }
  }

  private validateRelatedEntityInput(dto: CreateTaskDto | UpdateTaskDto): void {
    if (dto.relatedEntityType && !dto.relatedEntityId) {
      throw new BadRequestException(
        'relatedEntityId is required when relatedEntityType is provided',
      );
    }

    if (dto.relatedEntityId && !dto.relatedEntityType) {
      throw new BadRequestException(
        'relatedEntityType is required when relatedEntityId is provided',
      );
    }
  }

  private async validateAssignedUser(
    companyId: string,
    assignedToId?: string,
  ): Promise<void> {
    if (!assignedToId) {
      return;
    }

    const hasMembership = await this.membershipsService.existsActiveMembership(
      assignedToId,
      companyId,
    );

    if (!hasMembership) {
      throw new BadRequestException(
        'Assigned user is not an active member of this company',
      );
    }
  }

  private async ensureFileExists(
    companyId: string,
    fileId: string,
  ): Promise<void> {
    const file = await this.filesRepository.findOne({
      where: {
        id: fileId,
        companyId,
      },
    });

    if (!file) {
      throw new NotFoundException('File not found');
    }
  }

  private cleanOptionalString(value?: string): string | null {
    if (value === undefined) {
      return null;
    }

    const cleaned = value.trim();

    return cleaned.length > 0 ? cleaned : null;
  }
}
