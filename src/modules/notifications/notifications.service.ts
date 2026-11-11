import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Not, Repository } from 'typeorm';

import { RequestUser } from '../auth/types/request-user.type';
import { TaskAssignee } from '../tasks/entities/task-assignee.entity';
import { Task } from '../tasks/entities/task.entity';
import { TaskAssigneeRole } from '../tasks/enums/task-assignee-role.enum';
import { TaskStatus } from '../tasks/enums/task-status.enum';
import { TaskStepStatus } from '../tasks/enums/task-step-status.enum';
import { User } from '../users/entities/user.entity';
import { FindNotificationsQueryDto } from './dto/find-notifications-query.dto';
import { NotificationPreferencesService } from './notification-preferences.service';
import { Notification } from './entities/notification.entity';
import { NotificationEntityType } from './enums/notification-entity-type.enum';
import { NotificationReadStatus } from './enums/notification-read-status.enum';
import { NotificationType } from './enums/notification-type.enum';

type CreateNotificationInput = {
  companyId?: string | null;
  recipientUserId: string;
  /** Who did the thing. Left out for the platform's own reminders. */
  actorUserId?: string | null;
  type: NotificationType;
  title: string;
  message: string;
  entityType?: NotificationEntityType | null;
  entityId?: string | null;
  metadata?: Record<string, unknown>;
};

/** A person as a notification names them. */
type PersonRef = { id: string; fullName: string };

/** Somebody on the step a task is on right now. */
type CurrentAssigneeRef = PersonRef & {
  role: TaskAssigneeRole | null;
  status: TaskStepStatus | TaskStatus;
  stepOrder: number | null;
};

/**
 * A notification as the bell shows it: the stored row, plus the people it is
 * about, resolved for the whole page at once rather than one request each.
 *
 * - actionBy          who did the thing (null on reminders, and on
 *                     notifications written before this was recorded)
 * - createdBy         who created the task
 * - assignedTo        who the task is with now — on a flow, the first person
 *                     on the live step still working on it
 * - currentAssignees  everybody on the live step (or the one assignee of a
 *                     task without steps)
 * - task              the task's title and status now
 *
 * The task fields are what the task looks like now, not when the
 * notification was written; `message` keeps the wording of that moment.
 */
export type NotificationView = Notification & {
  actionBy: PersonRef | null;
  createdBy: PersonRef | null;
  assignedTo: PersonRef | null;
  currentAssignees: CurrentAssigneeRef[];
  task: { id: string; title: string; status: TaskStatus } | null;
};

/** Statuses of the people on a flow's live step. */
const LIVE_STEP = [
  TaskStepStatus.TODO,
  TaskStepStatus.IN_PROGRESS,
  TaskStepStatus.SUBMITTED,
  TaskStepStatus.IN_REVIEW,
];

@Injectable()
export class NotificationsService {
  constructor(
    @InjectRepository(Notification)
    private readonly notificationsRepository: Repository<Notification>,

    private readonly preferencesService: NotificationPreferencesService,
  ) {}

  async create(input: CreateNotificationInput): Promise<Notification> {
    if (!input.recipientUserId) {
      throw new Error('recipientUserId is required');
    }

    const notification = this.notificationsRepository.create({
      companyId: input.companyId ?? null,
      recipientUserId: input.recipientUserId,
      actorUserId: input.actorUserId ?? null,
      type: input.type,
      title: input.title.trim(),
      message: input.message.trim(),
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null,
      metadata: input.metadata ?? {},
      readAt: null,
    });

    return this.notificationsRepository.save(notification);
  }

  async createMany(inputs: CreateNotificationInput[]): Promise<Notification[]> {
    const validInputs = inputs.filter((input) => input.recipientUserId);

    if (validInputs.length === 0) {
      return [];
    }

    const notifications = validInputs.map((input) =>
      this.notificationsRepository.create({
        companyId: input.companyId ?? null,
        recipientUserId: input.recipientUserId,
        actorUserId: input.actorUserId ?? null,
        type: input.type,
        title: input.title.trim(),
        message: input.message.trim(),
        entityType: input.entityType ?? null,
        entityId: input.entityId ?? null,
        metadata: input.metadata ?? {},
        readAt: null,
      }),
    );

    return this.notificationsRepository.save(notifications);
  }

  async findMine(currentUser: RequestUser, query: FindNotificationsQueryDto) {
    const limit = query.limit ?? 25;
    const offset = query.offset ?? 0;

    const where: Record<string, unknown> = {
      recipientUserId: currentUser.id,
    };

    if (query.companyId) {
      where.companyId = query.companyId;
    }

    // A muted type is still stored — the person can go and look for it — but
    // it does not reach the bell unless they ask for it.
    const mutedTypes = query.includeMuted
      ? []
      : await this.preferencesService.findMutedTypes(currentUser.id);

    if (query.type) {
      if (mutedTypes.includes(query.type)) {
        return { items: [], total: 0, limit, offset };
      }

      where.type = query.type;
    } else if (mutedTypes.length > 0) {
      where.type = Not(In(mutedTypes));
    }

    if (query.readStatus === NotificationReadStatus.READ) {
      where.readAt = Not(IsNull());
    }

    if (query.readStatus === NotificationReadStatus.UNREAD) {
      where.readAt = IsNull();
    }

    const [items, total] = await this.notificationsRepository.findAndCount({
      where,
      order: {
        createdAt: 'DESC',
      },
      take: limit,
      skip: offset,
    });

    return {
      items: await this.withPeople(items),
      total,
      limit,
      offset,
    };
  }

  async getUnreadCount(currentUser: RequestUser) {
    const mutedTypes = await this.preferencesService.findMutedTypes(
      currentUser.id,
    );

    const where: Record<string, unknown> = {
      recipientUserId: currentUser.id,
      readAt: IsNull(),
    };

    if (mutedTypes.length > 0) {
      where.type = Not(In(mutedTypes));
    }

    const count = await this.notificationsRepository.count({
      where,
    });

    return {
      unreadCount: count,
    };
  }

  async markAsRead(
    currentUser: RequestUser,
    notificationId: string,
  ): Promise<NotificationView> {
    const notification = await this.notificationsRepository.findOne({
      where: {
        id: notificationId,
        recipientUserId: currentUser.id,
      },
    });

    if (!notification) {
      throw new NotFoundException('Notification not found');
    }

    if (!notification.readAt) {
      notification.readAt = new Date();
      await this.notificationsRepository.save(notification);
    }

    const [view] = await this.withPeople([notification]);

    return view;
  }

  async markAllAsRead(currentUser: RequestUser): Promise<{ updated: number }> {
    const result = await this.notificationsRepository.update(
      {
        recipientUserId: currentUser.id,
        readAt: IsNull(),
      },
      {
        readAt: new Date(),
      },
    );

    return {
      updated: result.affected ?? 0,
    };
  }

  /**
   * Adds the people a page of notifications is about. Three queries for the
   * whole page, whatever its size: the tasks, the people on their live
   * steps, and the names of everybody involved.
   */
  private async withPeople(items: Notification[]): Promise<NotificationView[]> {
    if (items.length === 0) {
      return [];
    }

    const manager = this.notificationsRepository.manager;

    const taskIds = [
      ...new Set(
        items.flatMap((item) =>
          item.entityType === NotificationEntityType.TASK && item.entityId
            ? [item.entityId]
            : [],
        ),
      ),
    ];

    const tasks =
      taskIds.length > 0
        ? await manager.getRepository(Task).find({
            where: { id: In(taskIds) },
            select: {
              id: true,
              title: true,
              status: true,
              createdById: true,
              assignedToId: true,
            },
          })
        : [];

    const liveRows =
      taskIds.length > 0
        ? await manager.getRepository(TaskAssignee).find({
            where: { taskId: In(taskIds), status: In(LIVE_STEP) },
            select: {
              id: true,
              taskId: true,
              userId: true,
              role: true,
              status: true,
              stepOrder: true,
              createdAt: true,
            },
            order: { stepOrder: 'ASC', createdAt: 'ASC' },
          })
        : [];

    // Only one step is ever live; should two look it, the earlier one is.
    const liveByTask = new Map<string, TaskAssignee[]>();

    for (const row of liveRows) {
      const current = liveByTask.get(row.taskId) ?? [];

      if (current.length === 0 || current[0].stepOrder === row.stepOrder) {
        liveByTask.set(row.taskId, [...current, row]);
      }
    }

    const userIds = new Set<string>();

    for (const item of items) {
      if (item.actorUserId) {
        userIds.add(item.actorUserId);
      }
    }

    for (const task of tasks) {
      if (task.createdById) {
        userIds.add(task.createdById);
      }

      if (task.assignedToId) {
        userIds.add(task.assignedToId);
      }
    }

    for (const row of liveRows) {
      userIds.add(row.userId);
    }

    const users =
      userIds.size > 0
        ? await manager.getRepository(User).find({
            where: { id: In([...userIds]) },
            select: { id: true, fullName: true },
          })
        : [];

    const names = new Map(users.map((user) => [user.id, user.fullName]));
    const person = (id: string | null | undefined): PersonRef | null =>
      id && names.has(id) ? { id, fullName: names.get(id) ?? '' } : null;
    const taskById = new Map(tasks.map((task) => [task.id, task]));

    return items.map((item) => {
      const task =
        item.entityType === NotificationEntityType.TASK && item.entityId
          ? taskById.get(item.entityId)
          : undefined;

      const live = task ? (liveByTask.get(task.id) ?? []) : [];
      const assignedTo = task ? person(task.assignedToId) : null;

      const currentAssignees: CurrentAssigneeRef[] =
        live.length > 0
          ? live.flatMap((row) => {
              const ref = person(row.userId);

              return ref
                ? [
                    {
                      ...ref,
                      role: row.role,
                      status: row.status,
                      stepOrder: row.stepOrder,
                    },
                  ]
                : [];
            })
          : task && assignedTo
            ? [
                {
                  ...assignedTo,
                  role: null,
                  status: task.status,
                  stepOrder: null,
                },
              ]
            : [];

      return Object.assign(item, {
        actionBy: person(item.actorUserId),
        createdBy: task ? person(task.createdById) : null,
        assignedTo,
        currentAssignees,
        task: task
          ? { id: task.id, title: task.title, status: task.status }
          : null,
      });
    });
  }
}
