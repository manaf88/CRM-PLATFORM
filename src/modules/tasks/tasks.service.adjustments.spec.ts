import { NotFoundException } from '@nestjs/common';

import { RequestUser } from '../auth/types/request-user.type';
import { NotificationsService } from '../notifications/notifications.service';
import { PlatformRole } from '../users/enums/platform-role.enum';
import { TaskAssignee } from './entities/task-assignee.entity';
import { Task } from './entities/task.entity';
import { TaskAssigneeRole } from './enums/task-assignee-role.enum';
import { TaskStatus } from './enums/task-status.enum';
import { TaskType } from './enums/task-type.enum';
import { TaskApproverResolverService } from './task-approver-resolver.service';
import { TasksService } from './tasks.service';

/**
 * The October adjustments: several task types with free wording for OTHER,
 * drafts that nobody else can see, and telling the supervisor when work
 * actually starts.
 */
describe('TasksService adjustments', () => {
  const COMPANY = 'company-1';

  const user = (id: string, platformRole = PlatformRole.USER): RequestUser => ({
    id,
    email: `${id}@example.com`,
    fullName: id,
    platformRole,
  });

  const MARIA = user('maria'); // account manager, writes the task
  const YASIN = user('yasin'); // the designer doing it

  const build = (
    existing: Partial<Task> = {},
    resolver: Partial<{
      approverId: string | null;
      supervisors: string[];
    }> = {},
    initialAssignees?: Partial<TaskAssignee>[],
  ) => {
    let stored = {
      id: 'task-1',
      companyId: COMPANY,
      title: 'May carousel',
      status: TaskStatus.TODO,
      taskTypes: [],
      customTaskType: null,
      isDraft: false,
      createdById: MARIA.id,
      assignedToId: YASIN.id,
      approverId: 'omar',
      startedAt: null,
      relatedEntityType: null,
      relatedEntityId: null,
      sequence: null,
      ...existing,
    } as unknown as Task;

    const notified: { recipientUserId: string; type: string }[] = [];
    const attached: unknown[] = [];
    const removed: unknown[] = [];

    const taskRepository = {
      create: (row: Partial<Task>) => ({ id: 'task-1', ...row }) as Task,
      findOne: () => Promise.resolve(stored),
      find: () => Promise.resolve([]),
      save: (row: Task) => {
        stored = row;

        return Promise.resolve(row);
      },
      remove: (row: Task) => {
        removed.push(row);

        return Promise.resolve(row);
      },
    };

    const assigneeRows: Partial<TaskAssignee>[] = [...(initialAssignees ?? [])];
    const activities: { action: string; metadata: unknown }[] = [];

    const assigneeRepository = {
      create: (row: Partial<TaskAssignee>) => row,
      save: (rows: Partial<TaskAssignee>[]) => {
        assigneeRows.push(...rows);

        return Promise.resolve(rows);
      },
      find: () => Promise.resolve([...assigneeRows]),
      remove: (rows: Partial<TaskAssignee>[]) => {
        for (const row of rows) {
          assigneeRows.splice(assigneeRows.indexOf(row), 1);
        }

        return Promise.resolve(rows);
      },
      count: (query: { where: { userId: string } }) =>
        Promise.resolve(
          assigneeRows.filter((row) => row.userId === query.where.userId)
            .length,
        ),
    };

    const activityRepository = {
      create: (row: unknown) => row,
      save: (row: { action: string; metadata: unknown }) => {
        activities.push(row);

        return Promise.resolve(row);
      },
    };

    const manager = {
      getRepository: (entity: unknown) =>
        entity === Task
          ? taskRepository
          : entity === TaskAssignee
            ? assigneeRepository
            : activityRepository,
    };

    const queryBuilder = {
      where: () => queryBuilder,
      andWhere: () => queryBuilder,
      leftJoin: () => queryBuilder,
      addSelect: () => queryBuilder,
      getOne: () => Promise.resolve(stored),
    };

    const notificationsService = {
      create: (input: { recipientUserId: string; type: string }) => {
        notified.push(input);

        return Promise.resolve(input);
      },
      createMany: (inputs: { recipientUserId: string; type: string }[]) => {
        notified.push(...inputs);

        return Promise.resolve(inputs);
      },
    };

    const approverResolver = {
      resolveApproverId: () => Promise.resolve(resolver.approverId ?? null),
      resolveSupervisorIds: () => Promise.resolve(resolver.supervisors ?? []),
    };

    const service = new TasksService(
      {
        createQueryBuilder: () => queryBuilder,
        findOne: () => Promise.resolve(null),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        existsActiveMembership: (userId: string) =>
          Promise.resolve(userId !== 'stranger'),
      } as never,
      {
        transaction: (callback: (m: unknown) => Promise<unknown>) =>
          callback(manager),
        getRepository: () => assigneeRepository,
      } as never,
      notificationsService as unknown as NotificationsService,
      approverResolver as unknown as TaskApproverResolverService,
      {
        attachMany: (_m: unknown, input: unknown) => {
          attached.push(input);

          return Promise.resolve();
        },
        removeAllFor: () => Promise.resolve(),
      } as never,
    );

    return {
      service,
      assigneeRows,
      activities,
      stored: () => stored,
      notified,
      attached,
      removed,
    };
  };

  describe('task types', () => {
    it('keeps several types at once', async () => {
      const { service, stored } = build();

      await service.create(
        COMPANY,
        {
          title: 'Reel for the launch',
          taskTypes: [TaskType.REELS, TaskType.PHOTO_SHOOT, TaskType.CAPTIONS],
        },
        MARIA,
      );

      expect(stored().taskTypes).toEqual([
        TaskType.REELS,
        TaskType.PHOTO_SHOOT,
        TaskType.CAPTIONS,
      ]);
      expect(stored().customTaskType).toBeNull();
    });

    it('requires the wording when OTHER is chosen', async () => {
      const { service } = build();

      await expect(
        service.create(
          COMPANY,
          { title: 'Something new', taskTypes: [TaskType.OTHER] },
          MARIA,
        ),
      ).rejects.toMatchObject({
        response: { code: 'CUSTOM_TASK_TYPE_REQUIRED' },
      });
    });

    it('stores the wording with OTHER, trimmed', async () => {
      const { service, stored } = build();

      await service.create(
        COMPANY,
        {
          title: 'Event booth',
          taskTypes: [TaskType.OTHER, TaskType.DESIGN],
          customTaskType: '  Event setup  ',
        },
        MARIA,
      );

      expect(stored().customTaskType).toBe('Event setup');
    });

    it('drops stale wording once OTHER is unticked', async () => {
      const { service, stored } = build({
        taskTypes: [TaskType.OTHER],
        customTaskType: 'Event setup',
      });

      await service.update(
        COMPANY,
        'task-1',
        { taskTypes: [TaskType.DESIGN] },
        MARIA,
      );

      expect(stored().taskTypes).toEqual([TaskType.DESIGN]);
      expect(stored().customTaskType).toBeNull();
    });

    it('still understands the old single taskType for one release', async () => {
      const { service, stored } = build();

      await service.create(
        COMPANY,
        { title: 'Follow the client up', taskType: 'FOLLOW_UP' },
        MARIA,
      );

      expect(stored().taskTypes).toEqual([TaskType.OTHER]);
      expect(stored().customTaskType).toBe('Follow up');
    });

    it('rejects an old value it does not know', async () => {
      const { service } = build();

      await expect(
        service.create(COMPANY, { title: 'Hmm', taskType: 'NONSENSE' }, MARIA),
      ).rejects.toMatchObject({ response: { code: 'UNKNOWN_TASK_TYPE' } });
    });
  });

  describe('drafts', () => {
    it('saves a draft without telling the assignee', async () => {
      const { service, stored, notified } = build();

      await service.create(
        COMPANY,
        {
          title: 'Half-written brief',
          assignedToId: YASIN.id,
          isDraft: true,
        },
        MARIA,
      );

      expect(stored().isDraft).toBe(true);
      expect(notified).toEqual([]);
    });

    it('hides a draft from everybody but its author', async () => {
      const { service } = build({ isDraft: true });

      await expect(
        service.findOne(COMPANY, 'task-1', YASIN),
      ).rejects.toBeInstanceOf(NotFoundException);

      await expect(
        service.findOne(COMPANY, 'task-1', MARIA),
      ).resolves.toBeDefined();
    });

    it('lets an admin see a draft', async () => {
      const { service } = build({ isDraft: true });

      await expect(
        service.findOne(
          COMPANY,
          'task-1',
          user('admin', PlatformRole.AGENCY_ADMIN),
        ),
      ).resolves.toBeDefined();
    });

    it('will not move a draft, even for its author', async () => {
      const { service } = build({ isDraft: true });

      await expect(
        service.updateStatus(
          COMPANY,
          'task-1',
          { status: TaskStatus.IN_PROGRESS },
          MARIA,
        ),
      ).rejects.toMatchObject({ response: { code: 'TASK_IS_DRAFT' } });
    });

    it('publishing issues it, tells the assignee, and asks the matrix again', async () => {
      const { service, stored, notified } = build(
        { isDraft: true, approverId: null },
        { approverId: 'omar' },
      );

      await service.publishDraft(COMPANY, 'task-1', MARIA);

      expect(stored().isDraft).toBe(false);
      expect(stored().approverId).toBe('omar');
      expect(notified).toEqual([
        expect.objectContaining({
          recipientUserId: YASIN.id,
          type: 'TASK_ASSIGNED',
        }),
      ]);
    });

    it('refuses to publish twice', async () => {
      const { service } = build({ isDraft: false });

      await expect(
        service.publishDraft(COMPANY, 'task-1', MARIA),
      ).rejects.toMatchObject({ response: { code: 'NOT_A_DRAFT' } });
    });

    it('deletes a draft, but never an issued task', async () => {
      const draft = build({ isDraft: true });

      await draft.service.deleteDraft(COMPANY, 'task-1', MARIA);

      expect(draft.removed).toHaveLength(1);

      const issued = build({ isDraft: false });

      await expect(
        issued.service.deleteDraft(COMPANY, 'task-1', MARIA),
      ).rejects.toMatchObject({ response: { code: 'NOT_A_DRAFT' } });
    });
  });

  describe('when work starts', () => {
    it('tells the supervisors the first time the task goes IN_PROGRESS', async () => {
      const { service, stored, notified } = build(
        { taskTypes: [TaskType.DESIGN] },
        { supervisors: ['art-director'] },
      );

      await service.updateStatus(
        COMPANY,
        'task-1',
        { status: TaskStatus.IN_PROGRESS },
        YASIN,
      );

      expect(stored().startedAt).toBeInstanceOf(Date);

      const started = notified.filter((n) => n.type === 'TASK_STARTED');

      expect(started).toEqual([
        expect.objectContaining({ recipientUserId: 'art-director' }),
      ]);
    });

    it('does not tell anybody twice', async () => {
      const { service, notified } = build(
        { startedAt: new Date('2026-10-01T09:00:00Z') },
        { supervisors: ['art-director'] },
      );

      await service.updateStatus(
        COMPANY,
        'task-1',
        { status: TaskStatus.IN_PROGRESS },
        YASIN,
      );

      expect(notified.filter((n) => n.type === 'TASK_STARTED')).toEqual([]);
    });

    it('falls back to the approver when nobody supervises that area', async () => {
      const { service, notified } = build(
        { approverId: 'omar' },
        { supervisors: [] },
      );

      await service.updateStatus(
        COMPANY,
        'task-1',
        { status: TaskStatus.IN_PROGRESS },
        YASIN,
      );

      expect(notified.filter((n) => n.type === 'TASK_STARTED')).toEqual([
        expect.objectContaining({ recipientUserId: 'omar' }),
      ]);
    });

    it('does not notify the person who started it', async () => {
      const { service, notified } = build({}, { supervisors: [YASIN.id] });

      await service.updateStatus(
        COMPANY,
        'task-1',
        { status: TaskStatus.IN_PROGRESS },
        YASIN,
      );

      expect(notified.filter((n) => n.type === 'TASK_STARTED')).toEqual([]);
    });
  });
  describe('several people, each in a role', () => {
    const AMR = user('amr'); // art director, creates the task

    it('puts everybody on the task in their role and tells each of them', async () => {
      const { service, assigneeRows, stored, notified } = build();

      await service.create(
        COMPANY,
        {
          title: 'Launch carousel',
          assignees: [
            { userId: 'yasin', role: TaskAssigneeRole.DESIGNER },
            { userId: 'jessika', role: TaskAssigneeRole.ACCOUNT_MANAGER },
            { userId: 'sara', role: TaskAssigneeRole.CONTENT_CREATOR },
          ],
        },
        AMR,
      );

      expect(assigneeRows.map((row) => [row.userId, row.role])).toEqual([
        ['yasin', TaskAssigneeRole.DESIGNER],
        ['jessika', TaskAssigneeRole.ACCOUNT_MANAGER],
        ['sara', TaskAssigneeRole.CONTENT_CREATOR],
      ]);
      // With no lead named, the first person is the lead.
      expect(stored().assignedToId).toBe('yasin');

      const assigned = notified.filter((n) => n.type === 'TASK_ASSIGNED');

      expect(assigned).toHaveLength(3);
      expect(assigned).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            recipientUserId: 'yasin',
            message: 'You were added to "Launch carousel" as Designer',
          }),
          expect.objectContaining({
            recipientUserId: 'jessika',
            message: 'You were added to "Launch carousel" as Account Manager',
          }),
        ]),
      );
    });

    it('refuses the same person twice in the same role', async () => {
      const { service } = build();

      await expect(
        service.create(
          COMPANY,
          {
            title: 'Twice',
            assignees: [
              { userId: 'yasin', role: TaskAssigneeRole.DESIGNER },
              { userId: 'yasin', role: TaskAssigneeRole.DESIGNER },
            ],
          },
          AMR,
        ),
      ).rejects.toMatchObject({ response: { code: 'DUPLICATE_ASSIGNEE' } });
    });

    it('refuses somebody who does not work on this client', async () => {
      const { service } = build();

      await expect(
        service.create(
          COMPANY,
          {
            title: 'Outsider',
            assignees: [
              { userId: 'stranger', role: TaskAssigneeRole.DESIGNER },
            ],
          },
          AMR,
        ),
      ).rejects.toMatchObject({ response: { code: 'ASSIGNEE_NOT_A_MEMBER' } });
    });

    it('on edit, tells only the people who were added', async () => {
      const { service, notified, assigneeRows, activities } = build(
        { assignedToId: 'yasin' },
        {},
        [{ userId: 'yasin', role: TaskAssigneeRole.DESIGNER }],
      );

      await service.update(
        COMPANY,
        'task-1',
        {
          assignees: [
            { userId: 'yasin', role: TaskAssigneeRole.DESIGNER },
            { userId: 'jessika', role: TaskAssigneeRole.ACCOUNT_MANAGER },
          ],
        },
        AMR,
      );

      expect(assigneeRows).toHaveLength(2);
      expect(
        notified
          .filter((n) => n.type === 'TASK_ASSIGNED')
          .map((n) => n.recipientUserId),
      ).toEqual(['jessika']);
      expect(activities.some((a) => a.action === 'ASSIGNEES_CHANGED')).toBe(
        true,
      );
    });

    it('lets anybody on the task submit it, not only the lead', async () => {
      const { service, stored } = build(
        {
          status: TaskStatus.IN_PROGRESS,
          assignedToId: 'jessika',
          approverId: 'omar',
        },
        {},
        [{ userId: 'yasin', role: TaskAssigneeRole.DESIGNER }],
      );

      await service.submitForReview(COMPANY, 'task-1', YASIN);

      expect(stored().status).toBe(TaskStatus.IN_REVIEW);
    });
  });
});
