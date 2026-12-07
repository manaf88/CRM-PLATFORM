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
import { assertClientActive } from '../../common/client-status';
import { FileEntity } from '../files/entities/file.entity';
import { TASK_CANCEL_ROLES } from '../memberships/enums/role-groups';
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
import { SubmitTaskStepDto } from './dto/submit-task-step.dto';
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
  [TaskAssigneeRole.SUPPORTER]: 'Supporter',
  [TaskAssigneeRole.MARKETING_MANAGER]: 'Marketing Manager',
  [TaskAssigneeRole.ART_DIRECTOR]: 'Art Director',
  [TaskAssigneeRole.DESIGNER]: 'Designer',
  [TaskAssigneeRole.VIDEO_EDITOR]: 'Video Editor',
  [TaskAssigneeRole.VIDEOGRAPHER]: 'Videographer',
  [TaskAssigneeRole.SOFTWARE_DEVELOPER]: 'Software Developer',
  [TaskAssigneeRole.COPYWRITER]: 'Copywriter',
  [TaskAssigneeRole.CONTENT_CREATOR]: 'Content Creator',
  [TaskAssigneeRole.SOCIAL_MEDIA_MANAGER]: 'Social Media Manager',
  [TaskAssigneeRole.SALES_AGENT]: 'Sales Agent',
};

/** The three actions that own the IN_REVIEW state. */
type ReviewAction = 'submit-for-review' | 'approve' | 'request-changes';

/** One step of a flow as asked for: who works on it, and who signs it off. */
type StepPlan = {
  approverId: string | null;
  people: { userId: string; role: TaskAssigneeRole }[];
};

/** One step of a flow as stored: everybody on it, side by side. */
type StepGroup = {
  stepOrder: number;
  rows: TaskAssignee[];
};

/** What moving a flow along produced — and so who must be told what. */
type FlowOutcome = {
  /** People whose turn it just became. */
  reached: TaskAssignee[];
  /** The whole step they are on, for "alongside 2 others". */
  reachedStep: StepGroup | null;
  /** The step that just went to its approver. */
  inReview: StepGroup | null;
  /** The step that just closed. */
  completed: StepGroup | null;
  /** That was the last step: the task is done. */
  finished: boolean;
};

/** A person still working on their part of a step. */
const WORKING = [TaskStepStatus.TODO, TaskStepStatus.IN_PROGRESS];

/** A person who has handed their part in. */
const HANDED_IN = [
  TaskStepStatus.SUBMITTED,
  TaskStepStatus.IN_REVIEW,
  TaskStepStatus.DONE,
];

const latestDate = (dates: (Date | null)[]): Date | null =>
  dates.reduce<Date | null>(
    (latest, date) => (date && (!latest || date > latest) ? date : latest),
    null,
  );

const earliestDate = (dates: (Date | null)[]): Date | null =>
  dates.reduce<Date | null>(
    (earliest, date) =>
      date && (!earliest || date < earliest) ? date : earliest,
    null,
  );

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
    await assertClientActive(this.tasksRepository.manager, companyId);
    await this.validateAssignedUser(companyId, dto.assignedToId);
    await this.validateApprover(companyId, dto.approverId);
    this.validateRelatedEntityInput(dto);

    const plan = await this.validateAssignees(companyId, dto.assignees);

    // A task with people on it runs as a flow of steps, and the task's own
    // lead and approver are whoever holds the step that is live — at the
    // start, the first one.
    const stepped = plan.length > 0;

    const assignedToId = stepped
      ? plan[0].people[0].userId
      : (dto.assignedToId ?? null);

    const selection = this.taskTypeSelection(dto);
    const isDraft = dto.isDraft ?? false;

    // Naming an approver wins; otherwise the matrix answers "who approves this
    // kind of work for this client". Anything but a single clear answer leaves
    // the task without one, and the frontend asks for a name.
    const approverId = stepped
      ? plan[0].approverId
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

        const rows = await this.saveAssignees(manager, {
          companyId,
          taskId: savedTask.id,
          plan,
          assignedById: currentUser.id,
          firstStepNumber: 1,
        });

        // A draft's flow has not begun: nobody's turn yet.
        const outcome =
          rows.length > 0 && !isDraft
            ? await this.advance(manager, rows, new Date())
            : this.noOutcome();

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

        return { savedTask, outcome };
      })
      .then(async ({ savedTask, outcome }) => {
        // A draft tells nobody anything. Otherwise: in a flow, only the people
        // whose turn it is hear about it; the rest are told when it reaches
        // them.
        if (!savedTask.isDraft) {
          if (stepped) {
            await this.announce(savedTask, outcome, plan.length, currentUser);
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

    // "Reviews held by": the task's approver, or the approver of a live step.
    if (query.approverId) {
      qb.andWhere(
        new Brackets((inner) => {
          inner
            .where('task.approverId = :approverId')
            .orWhere(
              "EXISTS (SELECT 1 FROM task_assignees ta WHERE ta.task_id = task.id AND ta.approver_id = :approverId AND ta.status NOT IN ('PENDING', 'DONE'))",
            );
        }),
        { approverId: query.approverId },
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
      items: items.map((task) => this.withSteps(task)),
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

    return this.withSteps(task);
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

    const plan =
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
        plan !== undefined ? plan.length > 0 : existingStepCount > 0;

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

      let outcome = this.noOutcome();
      let joined: TaskAssignee[] = [];
      let stepCount = 0;

      if (plan !== undefined) {
        joined = await this.replaceSteps(manager, {
          task,
          plan,
          currentUser,
        });
      }

      if (stepped) {
        const rows = await this.loadSteps(manager, task.id);
        stepCount = this.groupSteps(rows).length;

        // "Omar is on holiday": a new approver goes on the live step.
        if (dto.approverId !== undefined) {
          const live = this.liveStep(this.groupSteps(rows));

          if (live) {
            for (const row of live.rows) {
              row.approverId = dto.approverId || null;
            }

            await manager.getRepository(TaskAssignee).save(live.rows);
          }
        }

        if (this.flowIsOpen(task)) {
          // Removing the last person still working on a step may be what
          // completes it; adding a step after the last may reopen the task.
          outcome = await this.advance(manager, rows, new Date());
          this.mirrorCurrentStep(task, rows);

          if (joined.length > 0 && !outcome.reachedStep) {
            outcome.reached = joined;
            outcome.reachedStep =
              this.groupSteps(rows).find(
                (step) => step.stepOrder === joined[0].stepOrder,
              ) ?? null;
          }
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
        outcome,
        stepCount,
      };
    });

    if (!result.savedTask.isDraft) {
      if (result.stepped) {
        await this.announce(
          result.savedTask,
          result.outcome,
          result.stepCount,
          currentUser,
        );
      } else {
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

      // A task somebody has to approve is finished by that approval, never
      // by its doer marking it Done (PO-02).
      if (dto.status === TaskStatus.DONE && task.approverId) {
        throw new ConflictException({
          statusCode: 409,
          error: 'Conflict',
          code: TaskApprovalErrorCode.REVIEW_ACTIONS_ONLY,
          message:
            'This task has an approver: submit it for review, and it is done when approved.',
          from: task.status,
          to: dto.status,
          actions: ['submit-for-review', 'approve'],
        });
      }

      if (dto.status === TaskStatus.CANCELED) {
        await this.assertMayCancel(task, currentUser);
      }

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
    dto: SubmitTaskStepDto = {},
  ): Promise<Task> {
    if (await this.hasSteps(taskId)) {
      return this.submitStep(companyId, taskId, dto, currentUser);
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
      items: items.map((task) => this.withSteps(task)),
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
      items: items.map((task) => this.withSteps(task)),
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

      // Publishing starts the flow: the first step becomes its people's turn.
      const rows = await this.loadSteps(manager, task.id);
      const stepped = rows.length > 0;
      const outcome = stepped
        ? await this.advance(manager, rows, new Date())
        : this.noOutcome();

      if (stepped) {
        this.mirrorCurrentStep(task, rows);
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

      return {
        savedTask,
        outcome,
        stepped,
        stepCount: this.groupSteps(rows).length,
      };
    });

    if (task.stepped) {
      await this.announce(
        task.savedTask,
        task.outcome,
        task.stepCount,
        currentUser,
      );
    } else {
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
   * Turns the list sent into the steps of a flow.
   *
   * Without `stepOrder`, every person is a step of their own, in the order
   * sent — what every client sent before steps could be shared. With it, on
   * everybody, people sharing a number work on that step side by side, and
   * the numbers are closed up into 1, 2, 3…
   *
   * Everybody, and every step approver, must be an active member of this
   * client. Nobody may be on the task twice in the same role, nor twice on
   * the same step; the same person in two roles on two steps is fine — a
   * small team's art director may also be the designer.
   */
  private async validateAssignees(
    companyId: string,
    assignees: TaskAssigneeInputDto[] | undefined,
  ): Promise<StepPlan[]> {
    if (!assignees || assignees.length === 0) {
      return [];
    }

    const numbered = assignees.filter((a) => a.stepOrder !== undefined).length;

    if (numbered > 0 && numbered < assignees.length) {
      throw new BadRequestException({
        statusCode: 400,
        error: 'Bad Request',
        code: TaskApprovalErrorCode.STEP_ORDER_REQUIRED,
        message:
          'Give every person a stepOrder, or nobody: a flow cannot be half numbered',
      });
    }

    const seen = new Set<string>();
    const byStep = new Map<number, TaskAssigneeInputDto[]>();

    assignees.forEach((assignee, index) => {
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

      const order = assignee.stepOrder ?? index + 1;
      byStep.set(order, [...(byStep.get(order) ?? []), assignee]);
    });

    const plan = [...byStep.keys()]
      .sort((a, b) => a - b)
      .map((order, index): StepPlan => {
        const people = byStep.get(order) ?? [];
        const onStep = new Set<string>();

        for (const person of people) {
          if (onStep.has(person.userId)) {
            throw new BadRequestException({
              statusCode: 400,
              error: 'Bad Request',
              code: TaskApprovalErrorCode.DUPLICATE_ASSIGNEE,
              message: 'The same person is listed twice on the same step',
              userId: person.userId,
              stepOrder: index + 1,
            });
          }

          onStep.add(person.userId);
        }

        const approverIds = [
          ...new Set(
            people.flatMap((person) =>
              person.approverId ? [person.approverId] : [],
            ),
          ),
        ];

        if (approverIds.length > 1) {
          throw new BadRequestException({
            statusCode: 400,
            error: 'Bad Request',
            code: TaskApprovalErrorCode.STEP_APPROVER_CONFLICT,
            message: 'A step has one approver: its people name different ones',
            stepOrder: index + 1,
            approverIds,
          });
        }

        return {
          approverId: approverIds[0] ?? null,
          people: people.map((person) => ({
            userId: person.userId,
            role: person.role,
          })),
        };
      });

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

    return plan;
  }

  /**
   * Writes steps in the order given, numbered from `firstStepNumber`, all of
   * them waiting. `advance` is what makes the first one somebody's turn.
   */
  private async saveAssignees(
    manager: EntityManager,
    input: {
      companyId: string;
      taskId: string;
      plan: StepPlan[];
      assignedById: string;
      firstStepNumber: number;
    },
  ): Promise<TaskAssignee[]> {
    if (input.plan.length === 0) {
      return [];
    }

    const repository = manager.getRepository(TaskAssignee);

    return repository.save(
      input.plan.flatMap((step, index) =>
        step.people.map((person) =>
          repository.create({
            companyId: input.companyId,
            taskId: input.taskId,
            userId: person.userId,
            role: person.role,
            approverId: step.approverId,
            stepOrder: input.firstStepNumber + index,
            status: TaskStepStatus.PENDING,
            reachedAt: null,
            assignedById: input.assignedById,
          }),
        ),
      ),
    );
  }

  /**
   * Brings the flow in line with the list sent.
   *
   * - Finished steps are history: same people, same approver, same place.
   * - A step with its approver keeps its people; its approver may change.
   * - The live step may gain people (it is their turn at once), lose people
   *   who have not started, and change approver. Whoever has started or
   *   handed in stays.
   * - Steps still ahead are replaced freely.
   *
   * Returns the people who joined the live step — they are the ones to tell.
   */
  private async replaceSteps(
    manager: EntityManager,
    input: {
      task: Task;
      plan: StepPlan[];
      currentUser: RequestUser;
    },
  ): Promise<TaskAssignee[]> {
    const repository = manager.getRepository(TaskAssignee);
    const groups = this.groupSteps(
      await this.loadSteps(manager, input.task.id),
    );
    const { plan } = input;

    const keyOf = (person: { userId: string; role: TaskAssigneeRole }) =>
      `${person.userId}:${person.role}`;
    const peopleOf = (people: { userId: string; role: TaskAssigneeRole }[]) =>
      people.map(keyOf).sort().join(',');

    const unchanged =
      groups.length === plan.length &&
      groups.every(
        (group, index) =>
          peopleOf(group.rows) === peopleOf(plan[index].people) &&
          this.stepApproverId(group) === plan[index].approverId,
      );

    if (unchanged) {
      return [];
    }

    const firstOpen = groups.findIndex(
      (group) =>
        ![TaskStepStatus.DONE, TaskStepStatus.IN_REVIEW].includes(
          this.stepStatus(group),
        ),
    );
    const fixed = firstOpen === -1 ? groups : groups.slice(0, firstOpen);
    const candidate = groups[fixed.length];
    const active =
      candidate &&
      [TaskStepStatus.TODO, TaskStepStatus.IN_PROGRESS].includes(
        this.stepStatus(candidate),
      )
        ? candidate
        : null;

    const refuse = (): never => {
      throw new ConflictException({
        statusCode: 409,
        error: 'Conflict',
        code: TaskApprovalErrorCode.STEP_FLOW_STARTED,
        message:
          'Steps that have started cannot be changed or reordered. Keep them first, as they are; on the live step, keep everybody who has started. Change only what is still ahead.',
        lockedSteps: [...fixed, ...(active ? [active] : [])].flatMap((group) =>
          group.rows
            .filter((row) => row.status !== TaskStepStatus.TODO)
            .map((row) => ({
              stepOrder: row.stepOrder,
              userId: row.userId,
              role: row.role,
              approverId: row.approverId,
            })),
        ),
      });
    };

    const toSave: TaskAssignee[] = [];
    const toRemove: TaskAssignee[] = [];
    const joined: TaskAssignee[] = [];

    fixed.forEach((group, index) => {
      const wanted = plan[index] as StepPlan | undefined;

      if (!wanted || peopleOf(group.rows) !== peopleOf(wanted.people)) {
        refuse();
      }

      const approverId = wanted?.approverId ?? null;

      if (approverId === this.stepApproverId(group)) {
        return;
      }

      // "Omar is on holiday": a step with its approver may get another one,
      // but not lose its approver altogether — nobody could ever finish it.
      if (this.stepStatus(group) !== TaskStepStatus.IN_REVIEW || !approverId) {
        refuse();
      }

      for (const row of group.rows) {
        row.approverId = approverId;
        toSave.push(row);
      }
    });

    if (active) {
      const wanted = plan[fixed.length] as StepPlan | undefined;
      const wantedKeys = new Set((wanted?.people ?? []).map(keyOf));
      const started = active.rows.filter(
        (row) => row.status !== TaskStepStatus.TODO,
      );

      if (started.some((row) => !wantedKeys.has(keyOf(row)))) {
        refuse();
      }

      const present = new Set(active.rows.map(keyOf));

      for (const row of active.rows) {
        if (wantedKeys.has(keyOf(row))) {
          row.approverId = wanted?.approverId ?? null;
          toSave.push(row);
        } else {
          toRemove.push(row);
        }
      }

      const now = new Date();

      for (const person of wanted?.people ?? []) {
        if (present.has(keyOf(person))) {
          continue;
        }

        const row = repository.create({
          companyId: input.task.companyId,
          taskId: input.task.id,
          userId: person.userId,
          role: person.role,
          approverId: wanted?.approverId ?? null,
          stepOrder: active.stepOrder,
          status: TaskStepStatus.TODO,
          reachedAt: now,
          assignedById: input.currentUser.id,
        });

        toSave.push(row);
        joined.push(row);
      }
    }

    const consumed = fixed.length + (active ? 1 : 0);
    const oldTail = groups.slice(consumed).flatMap((group) => group.rows);
    const lastKept = groups[consumed - 1] as StepGroup | undefined;

    toRemove.push(...oldTail);

    // Out first: a person moving from a later step to the live one, in the
    // same role, must not meet their old row on the way in.
    if (toRemove.length > 0) {
      await repository.remove(toRemove);
    }

    if (toSave.length > 0) {
      await repository.save(toSave);
    }

    await this.saveAssignees(manager, {
      companyId: input.task.companyId,
      taskId: input.task.id,
      plan: plan.slice(consumed),
      assignedById: input.currentUser.id,
      firstStepNumber: (lastKept?.stepOrder ?? 0) + 1,
    });

    const beforeRows = groups.flatMap((group) => group.rows);
    const afterPeople = plan.flatMap((step) => step.people);
    const before = new Set(beforeRows.map(keyOf));
    const after = new Set(afterPeople.map(keyOf));

    await this.writeActivity(manager, {
      companyId: input.task.companyId,
      taskId: input.task.id,
      userId: input.currentUser.id,
      action: TaskActivityAction.ASSIGNEES_CHANGED,
      metadata: {
        added: afterPeople
          .filter((person) => !before.has(keyOf(person)))
          .map((person) => ({ userId: person.userId, role: person.role })),
        removed: beforeRows
          .filter((row) => !after.has(keyOf(row)))
          .map((row) => ({ userId: row.userId, role: row.role })),
        steps: plan.flatMap((step, index) =>
          step.people.map((person) => ({
            stepOrder: index + 1,
            userId: person.userId,
            role: person.role,
            approverId: step.approverId,
          })),
        ),
      },
    });

    return this.flowIsOpen(input.task) ? joined : [];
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
        actorUserId: currentUser.id,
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
        actorUserId: currentUser.id,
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
        actorUserId: currentUser.id,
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
        actorUserId: currentUser.id,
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
        actorUserId: currentUser.id,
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
        actorUserId: currentUser.id,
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
          actorUserId: currentUser.id,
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
  //
  // A flow is a list of steps run one after another. A step is one or more
  // people working on it side by side — each in their own role, with their own
  // status and their own clock — and at most one approver for the step as a
  // whole. A step goes to its approver, or without one is finished, only once
  // everybody on it has handed their part in.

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
      order: { stepOrder: 'ASC', createdAt: 'ASC', id: 'ASC' },
    });
  }

  /** The people of a flow gathered into its steps, in the order they run. */
  private groupSteps(rows: TaskAssignee[]): StepGroup[] {
    const byStep = new Map<number, TaskAssignee[]>();

    for (const row of rows) {
      byStep.set(row.stepOrder, [...(byStep.get(row.stepOrder) ?? []), row]);
    }

    return [...byStep.entries()]
      .sort(([a], [b]) => a - b)
      .map(([stepOrder, stepRows]) => ({ stepOrder, rows: stepRows }));
  }

  /**
   * Where a step stands as a whole. Its people enter it together (TODO), go
   * to its approver together (IN_REVIEW) and leave it together (DONE); in
   * between each moves on their own, and the step is IN_PROGRESS as soon as
   * anybody has started or handed in their part.
   */
  private stepStatus(step: StepGroup): TaskStepStatus {
    const all = (status: TaskStepStatus) =>
      step.rows.every((row) => row.status === status);

    if (all(TaskStepStatus.PENDING)) {
      return TaskStepStatus.PENDING;
    }

    if (all(TaskStepStatus.DONE)) {
      return TaskStepStatus.DONE;
    }

    if (all(TaskStepStatus.IN_REVIEW)) {
      return TaskStepStatus.IN_REVIEW;
    }

    if (all(TaskStepStatus.TODO)) {
      return TaskStepStatus.TODO;
    }

    return TaskStepStatus.IN_PROGRESS;
  }

  private stepApproverId(step: StepGroup): string | null {
    return step.rows.find((row) => row.approverId)?.approverId ?? null;
  }

  /** The one step that is open right now, if any. */
  private liveStep(steps: StepGroup[]): StepGroup | undefined {
    return steps.find((step) => {
      const status = this.stepStatus(step);

      return (
        status !== TaskStepStatus.PENDING && status !== TaskStepStatus.DONE
      );
    });
  }

  /** A draft has not started its flow, and a cancelled task has left it. */
  private flowIsOpen(task: Task): boolean {
    return !task.isDraft && task.status !== TaskStatus.CANCELED;
  }

  private noOutcome(): FlowOutcome {
    return {
      reached: [],
      reachedStep: null,
      inReview: null,
      completed: null,
      finished: false,
    };
  }

  /**
   * The task's own fields always describe the live step: who is working on
   * it, who must approve it, its status, and the review clock. That is what
   * keeps My tasks, the approval queues, the ageing reminders and the
   * dashboards working on a flow without knowing about steps. With several
   * people on the step, `assignedToId` is the first of them still working.
   */
  private mirrorCurrentStep(task: Task, rows: TaskAssignee[]): void {
    const live = this.liveStep(this.groupSteps(rows));

    if (live) {
      const status = this.stepStatus(live);
      const working =
        live.rows.find((row) => WORKING.includes(row.status)) ?? live.rows[0];

      task.assignedToId = working.userId;
      task.approverId = this.stepApproverId(live);
      task.status =
        status === TaskStepStatus.IN_REVIEW
          ? TaskStatus.IN_REVIEW
          : status === TaskStepStatus.TODO
            ? TaskStatus.TODO
            : TaskStatus.IN_PROGRESS;
      task.submittedForReviewAt =
        status === TaskStepStatus.IN_REVIEW
          ? latestDate(live.rows.map((row) => row.submittedAt))
          : null;
      task.completedAt = null;

      return;
    }

    if (
      rows.length > 0 &&
      rows.every((row) => row.status === TaskStepStatus.DONE)
    ) {
      task.status = TaskStatus.DONE;
      task.submittedForReviewAt = null;
      task.completedAt = task.completedAt ?? new Date();
    }
  }

  /**
   * Moves the flow on as far as it goes by itself: a live step whose people
   * have all handed in goes to its approver, or — without one — is finished;
   * and when no step is open, the next one becomes its people's turn.
   *
   * `closed` is a step the caller has just finished (an approval), so the
   * outcome can say whether that finished the whole task.
   */
  private async advance(
    manager: EntityManager,
    rows: TaskAssignee[],
    now: Date,
    closed: StepGroup | null = null,
  ): Promise<FlowOutcome> {
    const repository = manager.getRepository(TaskAssignee);
    const outcome = this.noOutcome();
    outcome.completed = closed;

    const live = this.liveStep(this.groupSteps(rows));

    if (
      live &&
      live.rows.every((row) => row.status === TaskStepStatus.SUBMITTED)
    ) {
      if (this.stepApproverId(live)) {
        for (const row of live.rows) {
          row.status = TaskStepStatus.IN_REVIEW;
        }

        outcome.inReview = live;
      } else {
        for (const row of live.rows) {
          row.status = TaskStepStatus.DONE;
          row.completedAt = now;
        }

        outcome.completed = live;
      }

      await repository.save(live.rows);
    }

    const steps = this.groupSteps(rows);

    if (!this.liveStep(steps)) {
      const next = steps.find(
        (step) => this.stepStatus(step) === TaskStepStatus.PENDING,
      );

      if (next) {
        for (const row of next.rows) {
          row.status = TaskStepStatus.TODO;
          row.reachedAt = now;
        }

        await repository.save(next.rows);

        outcome.reached = next.rows;
        outcome.reachedStep = next;
      }
    }

    outcome.finished =
      outcome.completed !== null &&
      rows.length > 0 &&
      rows.every((row) => row.status === TaskStepStatus.DONE);

    return outcome;
  }

  private requireLiveStep(
    task: Task,
    rows: TaskAssignee[],
    action: string,
    allowed: TaskStepStatus[],
  ): StepGroup {
    const live = this.liveStep(this.groupSteps(rows));
    const status = live ? this.stepStatus(live) : null;

    if (
      task.status !== TaskStatus.CANCELED &&
      live &&
      status &&
      allowed.includes(status)
    ) {
      return live;
    }

    throw new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      code: TaskApprovalErrorCode.INVALID_TRANSITION,
      message: live
        ? `Step ${live.stepOrder} is ${status} and cannot take the action ${action}`
        : 'This task has no open step',
      from: status ?? task.status,
      action,
      stepOrder: live?.stepOrder ?? null,
    });
  }

  /**
   * The caller's own part of the live step. Nobody moves somebody else's
   * part — except an admin, who acts for the only person it can be, or for
   * the person they name with `onBehalfOfUserId`.
   */
  private myPart(
    step: StepGroup,
    currentUser: RequestUser,
    onBehalfOfUserId: string | undefined,
    action: string,
    allowed: TaskStepStatus[],
  ): TaskAssignee {
    const admin = this.isAdmin(currentUser);

    if (onBehalfOfUserId && onBehalfOfUserId !== currentUser.id && !admin) {
      throw new ForbiddenException({
        statusCode: 403,
        error: 'Forbidden',
        code: TaskApprovalErrorCode.NOT_YOUR_STEP,
        message: "Only an admin can act on somebody else's part of a step",
      });
    }

    let part = step.rows.find(
      (row) => row.userId === (onBehalfOfUserId ?? currentUser.id),
    );

    if (!part && !onBehalfOfUserId && admin) {
      const open = step.rows.filter((row) => allowed.includes(row.status));

      if (open.length > 1) {
        throw new ConflictException({
          statusCode: 409,
          error: 'Conflict',
          code: TaskApprovalErrorCode.STEP_ASSIGNEE_REQUIRED,
          message: `Several people are working on step ${step.stepOrder}: say whose part with onBehalfOfUserId`,
          stepOrder: step.stepOrder,
          userIds: open.map((row) => row.userId),
        });
      }

      part = open[0] ?? step.rows[0];
    }

    if (!part) {
      if (onBehalfOfUserId) {
        throw new UnprocessableEntityException({
          statusCode: 422,
          error: 'Unprocessable Entity',
          code: TaskApprovalErrorCode.NOT_IN_STEP,
          message: `That person is not on step ${step.stepOrder}`,
          stepOrder: step.stepOrder,
          userIds: [onBehalfOfUserId],
        });
      }

      throw new ForbiddenException({
        statusCode: 403,
        error: 'Forbidden',
        code: TaskApprovalErrorCode.NOT_YOUR_STEP,
        message: `It is not your turn: step ${step.stepOrder} belongs to somebody else`,
      });
    }

    if (!allowed.includes(part.status)) {
      throw new ConflictException({
        statusCode: 409,
        error: 'Conflict',
        code: TaskApprovalErrorCode.INVALID_TRANSITION,
        message: `This part of step ${step.stepOrder} is ${part.status} and cannot take the action ${action}`,
        from: part.status,
        action,
        stepOrder: step.stepOrder,
        userId: part.userId,
      });
    }

    return part;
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

  /**
   * What the history and the notifications say about a step. `stepId`,
   * `stepUserId` and `role` name one person: the one acting, or the step's
   * only person; on a step-wide event of a shared step they are null and
   * `stepUserIds` lists everybody.
   */
  private stepMetadata(
    step: StepGroup,
    person?: TaskAssignee,
  ): Record<string, unknown> {
    const one = person ?? (step.rows.length === 1 ? step.rows[0] : null);

    return {
      stepId: one?.id ?? null,
      stepOrder: step.stepOrder,
      stepUserId: one?.userId ?? null,
      role: one?.role ?? null,
      approverId: this.stepApproverId(step),
      stepUserIds: step.rows.map((row) => row.userId),
    };
  }

  /**
   * "Start" in a flow: the caller begins their part of the live step, and
   * only their clock starts. Any status other than IN_PROGRESS (and CANCELED,
   * handled before this) is refused — in a flow, status follows the steps.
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

      const rows = await this.loadSteps(manager, taskId);
      const step = this.requireLiveStep(task, rows, 'start', [
        TaskStepStatus.TODO,
        TaskStepStatus.IN_PROGRESS,
      ]);
      const part = this.myPart(
        step,
        currentUser,
        dto.onBehalfOfUserId,
        'start',
        [TaskStepStatus.TODO],
      );

      const now = new Date();
      const firstStart = part.startedAt === null;

      part.status = TaskStepStatus.IN_PROGRESS;
      part.startedAt = part.startedAt ?? now;
      await manager.getRepository(TaskAssignee).save(part);

      const fromStatus = task.status;

      this.mirrorCurrentStep(task, rows);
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
            ...this.stepMetadata(step, part),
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
   * The caller hands their part of the live step in. Once everybody on the
   * step has, it goes to the step's approver — or, with none, it is finished
   * and the next step becomes its people's turn.
   */
  private async submitStep(
    companyId: string,
    taskId: string,
    dto: SubmitTaskStepDto,
    currentUser: RequestUser,
  ): Promise<Task> {
    const result = await this.dataSource.transaction(async (manager) => {
      const task = await this.lockTask(manager, companyId, taskId);

      this.assertNotDraft(task, currentUser);

      const rows = await this.loadSteps(manager, taskId);
      const step = this.requireLiveStep(task, rows, 'submit-for-review', [
        TaskStepStatus.TODO,
        TaskStepStatus.IN_PROGRESS,
      ]);
      const part = this.myPart(
        step,
        currentUser,
        dto.onBehalfOfUserId,
        'submit-for-review',
        WORKING,
      );

      const now = new Date();
      const startedAt = part.startedAt ?? now;

      part.startedAt = startedAt;
      part.submittedAt = now;
      part.status = TaskStepStatus.SUBMITTED;
      await manager.getRepository(TaskAssignee).save(part);

      task.startedAt = task.startedAt ?? now;
      task.updatedById = currentUser.id;

      // On a shared step each hand-in is its own entry; on a step of one the
      // step-wide entry below says it all, as it always did.
      const shared = step.rows.length > 1;

      if (shared) {
        await this.writeActivity(manager, {
          companyId,
          taskId,
          userId: currentUser.id,
          action: TaskActivityAction.STEP_WORK_SUBMITTED,
          metadata: {
            ...this.stepMetadata(step, part),
            submittedCount: step.rows.filter(
              (row) => row.status === TaskStepStatus.SUBMITTED,
            ).length,
            assigneeCount: step.rows.length,
            workSeconds: Math.round(
              (now.getTime() - startedAt.getTime()) / 1000,
            ),
          },
        });
      }

      const outcome = await this.advance(manager, rows, now);

      this.mirrorCurrentStep(task, rows);
      const savedTask = await manager.getRepository(Task).save(task);

      const stepWide = this.stepMetadata(step, shared ? undefined : part);

      if (outcome.inReview) {
        await this.writeActivity(manager, {
          companyId,
          taskId,
          userId: currentUser.id,
          action: TaskActivityAction.TASK_SUBMITTED_FOR_REVIEW,
          metadata: stepWide,
        });
      } else if (outcome.completed) {
        await this.writeActivity(manager, {
          companyId,
          taskId,
          userId: currentUser.id,
          action: TaskActivityAction.STEP_COMPLETED,
          metadata: { ...stepWide, approved: false },
        });
      }

      return {
        savedTask,
        outcome,
        stepCount: this.groupSteps(rows).length,
      };
    });

    await this.announce(
      result.savedTask,
      result.outcome,
      result.stepCount,
      currentUser,
    );

    return this.findOne(companyId, taskId);
  }

  private async approveStep(
    companyId: string,
    taskId: string,
    currentUser: RequestUser,
  ): Promise<Task> {
    const result = await this.dataSource.transaction(async (manager) => {
      const task = await this.lockTask(manager, companyId, taskId);
      const rows = await this.loadSteps(manager, taskId);
      const step = this.requireLiveStep(task, rows, 'approve', [
        TaskStepStatus.IN_REVIEW,
      ]);

      this.assertStepOwner(
        this.stepApproverId(step),
        currentUser,
        `Only the approver of step ${step.stepOrder} can approve it`,
      );

      const now = new Date();

      for (const row of step.rows) {
        row.status = TaskStepStatus.DONE;
        row.reviewedAt = now;
        row.completedAt = now;
      }

      await manager.getRepository(TaskAssignee).save(step.rows);

      const outcome = await this.advance(manager, rows, now, step);

      this.mirrorCurrentStep(task, rows);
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
        outcome,
        stepCount: this.groupSteps(rows).length,
      };
    });

    await this.notifyManyQuietly(
      result.step.rows
        .filter((row) => row.userId !== currentUser.id)
        .map((row) => ({
          companyId: result.savedTask.companyId,
          recipientUserId: row.userId,
          actorUserId: currentUser.id,
          type: NotificationType.TASK_APPROVED,
          title: 'Your step was approved',
          message: `${currentUser.fullName} approved your step on "${result.savedTask.title}"`,
          entityId: result.savedTask.id,
          metadata: this.stepMetadata(result.step, row),
        })),
    );

    await this.announce(
      result.savedTask,
      result.outcome,
      result.stepCount,
      currentUser,
    );

    return this.findOne(companyId, taskId);
  }

  /**
   * Back to the same people, on the same step — never back to step one. On a
   * shared step the approver may send back only some of them (`userIds`);
   * the others keep their submission and wait for them.
   */
  private async requestStepChanges(
    companyId: string,
    taskId: string,
    dto: RequestTaskChangesDto,
    currentUser: RequestUser,
  ): Promise<Task> {
    const result = await this.dataSource.transaction(async (manager) => {
      const task = await this.lockTask(manager, companyId, taskId);
      const rows = await this.loadSteps(manager, taskId);
      const step = this.requireLiveStep(task, rows, 'request-changes', [
        TaskStepStatus.IN_REVIEW,
      ]);

      this.assertStepOwner(
        this.stepApproverId(step),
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

      const onStep = new Set(step.rows.map((row) => row.userId));
      const chosen = new Set(
        dto.userIds && dto.userIds.length > 0 ? dto.userIds : [...onStep],
      );
      const strangers = [...chosen].filter((userId) => !onStep.has(userId));

      if (strangers.length > 0) {
        throw new UnprocessableEntityException({
          statusCode: 422,
          error: 'Unprocessable Entity',
          code: TaskApprovalErrorCode.NOT_IN_STEP,
          message: `Only people on step ${step.stepOrder} can be asked to redo their part`,
          stepOrder: step.stepOrder,
          userIds: strangers,
        });
      }

      const now = new Date();
      const reopened: TaskAssignee[] = [];

      for (const row of step.rows) {
        row.reviewedAt = now;

        if (chosen.has(row.userId)) {
          row.status = TaskStepStatus.IN_PROGRESS;
          row.reviewNote = note;
          row.submittedAt = null;
          reopened.push(row);
        } else {
          row.status = TaskStepStatus.SUBMITTED;
        }
      }

      await manager.getRepository(TaskAssignee).save(step.rows);

      this.mirrorCurrentStep(task, rows);
      task.reviewNote = note;
      task.reviewedAt = now;
      task.updatedById = currentUser.id;
      const savedTask = await manager.getRepository(Task).save(task);

      await this.writeActivity(manager, {
        companyId,
        taskId,
        userId: currentUser.id,
        action: TaskActivityAction.TASK_CHANGES_REQUESTED,
        metadata: {
          ...this.stepMetadata(step),
          note,
          reopenedUserIds: reopened.map((row) => row.userId),
        },
      });

      return { savedTask, step, note, reopened };
    });

    await this.notifyManyQuietly(
      result.reopened
        .filter((row) => row.userId !== currentUser.id)
        .map((row) => ({
          companyId: result.savedTask.companyId,
          recipientUserId: row.userId,
          actorUserId: currentUser.id,
          type: NotificationType.TASK_CHANGES_REQUESTED,
          title: 'Changes requested on your step',
          message: `${currentUser.fullName} requested changes on your step of "${result.savedTask.title}": ${result.note}`,
          entityId: result.savedTask.id,
          metadata: {
            ...this.stepMetadata(result.step, row),
            note: result.note,
          },
        })),
    );

    return this.findOne(companyId, taskId);
  }

  /**
   * Tells whoever the flow just moved on to: the approver when a step goes
   * to review; everybody on a step that just became their turn; or — when
   * the last step closed — whoever created the task.
   */
  private async announce(
    task: Task,
    outcome: FlowOutcome,
    stepCount: number,
    currentUser: RequestUser,
  ): Promise<void> {
    if (outcome.inReview) {
      await this.notifyStepInReview(task, outcome.inReview, currentUser);
    }

    if (outcome.reachedStep && outcome.reached.length > 0) {
      await this.notifyStepReady(
        task,
        outcome.reached,
        outcome.reachedStep,
        stepCount,
        currentUser,
      );

      return;
    }

    if (
      outcome.finished &&
      task.createdById &&
      task.createdById !== currentUser.id
    ) {
      await this.notifyManyQuietly([
        {
          companyId: task.companyId,
          recipientUserId: task.createdById,
          actorUserId: currentUser.id,
          type: NotificationType.TASK_STATUS_CHANGED,
          title: 'Task finished',
          message: `Every step of "${task.title}" is done`,
          entityId: task.id,
          metadata: { status: task.status },
        },
      ]);
    }
  }

  private async notifyStepInReview(
    task: Task,
    step: StepGroup,
    currentUser: RequestUser,
  ): Promise<void> {
    const approverId = this.stepApproverId(step);

    if (!approverId || approverId === currentUser.id) {
      return;
    }

    await this.notifyManyQuietly([
      {
        companyId: task.companyId,
        recipientUserId: approverId,
        actorUserId: currentUser.id,
        type: NotificationType.TASK_SUBMITTED_FOR_REVIEW,
        title: 'Task waiting for your review',
        message:
          step.rows.length > 1
            ? `Everybody on step ${step.stepOrder} of "${task.title}" has submitted — it is waiting for your review`
            : `${currentUser.fullName} submitted "${task.title}" for your review`,
        entityId: task.id,
        metadata: {
          ...this.stepMetadata(step),
          submittedForReviewAt: task.submittedForReviewAt,
          assignedToId: task.assignedToId,
          priority: task.priority,
          dueDate: task.dueDate,
        },
      },
    ]);
  }

  /**
   * "It's your turn". Sent to the people whose step was just reached (or who
   * just joined a live step) — nobody further down the line hears about the
   * task yet.
   */
  private async notifyStepReady(
    task: Task,
    people: TaskAssignee[],
    step: StepGroup,
    stepCount: number,
    currentUser: RequestUser,
  ): Promise<void> {
    const others = step.rows.length - 1;
    const alongside =
      others > 0 ? `, alongside ${others} other${others === 1 ? '' : 's'}` : '';

    await this.notifyManyQuietly(
      people
        .filter((person) => person.userId !== currentUser.id)
        .map((person) => ({
          companyId: task.companyId,
          recipientUserId: person.userId,
          actorUserId: currentUser.id,
          type: NotificationType.TASK_ASSIGNED,
          title: 'Your turn on a task',
          message: `"${task.title}" is ready for you — step ${step.stepOrder} of ${stepCount}, as ${ASSIGNEE_ROLE_LABEL[person.role]}${alongside}`,
          entityId: task.id,
          metadata: {
            ...this.stepMetadata(step, person),
            stepCount,
            taskTypes: task.taskTypes,
            priority: task.priority,
            dueDate: task.dueDate,
          },
        })),
    );
  }

  private async notifyManyQuietly(
    inputs: {
      companyId: string;
      recipientUserId: string;
      actorUserId: string | null;
      type: NotificationType;
      title: string;
      message: string;
      entityId: string;
      metadata: Record<string, unknown>;
    }[],
  ): Promise<void> {
    if (inputs.length === 0) {
      return;
    }

    try {
      await this.notificationsService.createMany(
        inputs.map((input) => ({
          ...input,
          entityType: NotificationEntityType.TASK,
        })),
      );
    } catch (error) {
      this.logger.error(
        `Failed to create ${inputs[0].type} notification`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /**
   * People come back in the order the flow runs, and grouped as `steps`:
   * one entry per step with its status, approver and everybody on it.
   */
  private withSteps<T extends Task>(task: T): T {
    if (!task.assignees) {
      return task;
    }

    task.assignees.sort(
      (a, b) =>
        a.stepOrder - b.stepOrder ||
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
    );

    const steps = this.groupSteps(task.assignees).map((step) => {
      const status = this.stepStatus(step);

      return {
        stepOrder: step.stepOrder,
        status,
        approverId: this.stepApproverId(step),
        approver: step.rows.find((row) => row.approver)?.approver ?? null,
        reachedAt: earliestDate(step.rows.map((row) => row.reachedAt)),
        completedAt:
          status === TaskStepStatus.DONE
            ? latestDate(step.rows.map((row) => row.completedAt))
            : null,
        assigneeCount: step.rows.length,
        submittedCount: step.rows.filter((row) =>
          HANDED_IN.includes(row.status),
        ).length,
        assignees: step.rows,
      };
    });

    return Object.assign(task, { steps });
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

  /**
   * Cancelling stops the work of everybody on the task, so it belongs to the
   * person who created it, to those who hand work out on this client, and to
   * platform admins (PO-02).
   */
  private async assertMayCancel(
    task: Task,
    currentUser: RequestUser,
  ): Promise<void> {
    if (this.isAdmin(currentUser) || task.createdById === currentUser.id) {
      return;
    }

    const roles = await this.membershipsService.findActiveMembershipRoles(
      currentUser.id,
      task.companyId,
    );

    if (roles.some((role) => TASK_CANCEL_ROLES.includes(role))) {
      return;
    }

    throw new ForbiddenException({
      statusCode: 403,
      error: 'Forbidden',
      code: TaskApprovalErrorCode.CANCEL_NOT_ALLOWED,
      message:
        'Only the task creator, an Account Manager, Supporter, Social Media Manager, Art Director or Marketing Manager can cancel a task',
    });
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
