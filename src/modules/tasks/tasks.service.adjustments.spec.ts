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

    let nextStepId = 1;

    const assigneeRepository = {
      create: (row: Partial<TaskAssignee>) => ({
        id: `step-${nextStepId++}`,
        startedAt: null,
        submittedAt: null,
        reviewedAt: null,
        completedAt: null,
        reviewNote: null,
        ...row,
      }),
      save: <T extends Partial<TaskAssignee> | Partial<TaskAssignee>[]>(
        input: T,
      ) => {
        for (const row of Array.isArray(input) ? input : [input]) {
          if (!assigneeRows.includes(row)) {
            assigneeRows.push(row);
          }
        }

        return Promise.resolve(input);
      },
      find: () =>
        Promise.resolve(
          [...assigneeRows].sort(
            (a, b) => (a.stepOrder ?? 0) - (b.stepOrder ?? 0),
          ),
        ),
      remove: (rows: Partial<TaskAssignee>[]) => {
        for (const row of rows) {
          assigneeRows.splice(assigneeRows.indexOf(row), 1);
        }

        return Promise.resolve(rows);
      },
      count: (query: { where: { userId?: string } }) =>
        Promise.resolve(
          assigneeRows.filter(
            (row) =>
              query.where.userId === undefined ||
              row.userId === query.where.userId,
          ).length,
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
        // The client is ACTIVE: new work may be created (BE-AC-1).
        manager: { query: () => Promise.resolve([{ status: 'ACTIVE' }]) },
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
  describe('the step flow', () => {
    const AMR = user('amr'); // art director, creates the task
    const JESSIKA = user('jessika');
    const ALICE = user('alice');

    /** Jessika writes it, Alice approves her; then Yasin designs, no approval. */
    const FLOW = [
      {
        userId: 'jessika',
        role: TaskAssigneeRole.ACCOUNT_MANAGER,
        approverId: 'alice',
      },
      { userId: 'yasin', role: TaskAssigneeRole.DESIGNER },
    ];

    const created = async (resolver = {}) => {
      const harness = build({ createdById: AMR.id }, resolver);

      await harness.service.create(
        COMPANY,
        { title: 'Launch carousel', assignees: FLOW },
        AMR,
      );

      harness.notified.length = 0;

      return harness;
    };

    const stepOf = (
      rows: Partial<TaskAssignee>[],
      order: number,
    ): Partial<TaskAssignee> =>
      rows.find((row) => row.stepOrder === order) as Partial<TaskAssignee>;

    it('tells only the first person; the rest wait their turn', async () => {
      const { service, assigneeRows, stored, notified } = build();

      await service.create(
        COMPANY,
        { title: 'Launch carousel', assignees: FLOW },
        AMR,
      );

      expect(stepOf(assigneeRows, 1)).toMatchObject({
        userId: 'jessika',
        status: 'TODO',
        approverId: 'alice',
      });
      expect(stepOf(assigneeRows, 2)).toMatchObject({
        userId: 'yasin',
        status: 'PENDING',
      });

      // The task itself describes the live step.
      expect(stored().assignedToId).toBe('jessika');
      expect(stored().approverId).toBe('alice');

      expect(notified.map((n) => n.recipientUserId)).toEqual(['jessika']);
      expect(notified[0]).toMatchObject({
        message:
          '"Launch carousel" is ready for you — step 1 of 2, as Account Manager',
      });
    });

    it('starts only the live step, and only its owner may start it', async () => {
      const { service, assigneeRows } = await created();

      await expect(
        service.updateStatus(
          COMPANY,
          'task-1',
          { status: TaskStatus.IN_PROGRESS },
          YASIN,
        ),
      ).rejects.toMatchObject({ response: { code: 'NOT_YOUR_STEP' } });

      await service.updateStatus(
        COMPANY,
        'task-1',
        { status: TaskStatus.IN_PROGRESS },
        JESSIKA,
      );

      expect(stepOf(assigneeRows, 1)).toMatchObject({ status: 'IN_PROGRESS' });
      expect(stepOf(assigneeRows, 1).startedAt).toBeInstanceOf(Date);
      // Yasin's clock has not started: his step has not even reached him.
      expect(stepOf(assigneeRows, 2).startedAt).toBeNull();
    });

    it('in a flow, status follows the steps', async () => {
      const { service } = await created();

      await expect(
        service.updateStatus(
          COMPANY,
          'task-1',
          { status: TaskStatus.DONE },
          JESSIKA,
        ),
      ).rejects.toMatchObject({ response: { code: 'STEP_FLOW_ONLY' } });
    });

    it('hands a step with an approver to that approver, and only them', async () => {
      const { service, assigneeRows, stored, notified } = await created();

      await service.submitForReview(COMPANY, 'task-1', JESSIKA);

      expect(stepOf(assigneeRows, 1)).toMatchObject({ status: 'IN_REVIEW' });
      expect(stored().status).toBe(TaskStatus.IN_REVIEW);
      expect(stored().approverId).toBe('alice');
      expect(notified.map((n) => n.recipientUserId)).toEqual(['alice']);
    });

    it("moves on after the approval, and tells the next person it's their turn", async () => {
      const { service, assigneeRows, stored, notified } = await created();

      await service.submitForReview(COMPANY, 'task-1', JESSIKA);
      notified.length = 0;

      await service.approve(COMPANY, 'task-1', ALICE);

      expect(stepOf(assigneeRows, 1)).toMatchObject({ status: 'DONE' });
      expect(stepOf(assigneeRows, 2)).toMatchObject({ status: 'TODO' });
      expect(stored().assignedToId).toBe('yasin');
      expect(stored().status).toBe(TaskStatus.TODO);

      expect(notified).toEqual([
        expect.objectContaining({
          recipientUserId: 'jessika',
          type: 'TASK_APPROVED',
        }),
        expect.objectContaining({
          recipientUserId: 'yasin',
          type: 'TASK_ASSIGNED',
          message:
            '"Launch carousel" is ready for you — step 2 of 2, as Designer',
        }),
      ]);
    });

    it('stops anybody but the step approver approving', async () => {
      const { service } = await created();

      await service.submitForReview(COMPANY, 'task-1', JESSIKA);

      await expect(
        service.approve(COMPANY, 'task-1', AMR),
      ).rejects.toMatchObject({ response: { code: 'NOT_YOUR_STEP' } });
    });

    it('sends a step back to the same person, with the note', async () => {
      const { service, assigneeRows, notified } = await created();

      await service.submitForReview(COMPANY, 'task-1', JESSIKA);
      notified.length = 0;

      await service.requestChanges(
        COMPANY,
        'task-1',
        { note: 'Tighten the headline' },
        ALICE,
      );

      expect(stepOf(assigneeRows, 1)).toMatchObject({
        status: 'IN_PROGRESS',
        reviewNote: 'Tighten the headline',
      });
      expect(stepOf(assigneeRows, 2)).toMatchObject({ status: 'PENDING' });
      expect(notified.map((n) => n.recipientUserId)).toEqual(['jessika']);
    });

    it('a step with no approver finishes on submit; the last one finishes the task', async () => {
      const { service, assigneeRows, stored, notified } = await created();

      await service.submitForReview(COMPANY, 'task-1', JESSIKA);
      await service.approve(COMPANY, 'task-1', ALICE);
      notified.length = 0;

      await service.submitForReview(COMPANY, 'task-1', YASIN);

      expect(stepOf(assigneeRows, 2)).toMatchObject({ status: 'DONE' });
      expect(stored().status).toBe(TaskStatus.DONE);
      expect(notified).toEqual([
        expect.objectContaining({
          recipientUserId: AMR.id,
          title: 'Task finished',
        }),
      ]);
    });

    it('refuses an approver who is not on this client', async () => {
      const { service } = build();

      await expect(
        service.create(
          COMPANY,
          {
            title: 'Outside approval',
            assignees: [
              {
                userId: 'yasin',
                role: TaskAssigneeRole.DESIGNER,
                approverId: 'stranger',
              },
            ],
          },
          AMR,
        ),
      ).rejects.toMatchObject({ response: { code: 'ASSIGNEE_NOT_A_MEMBER' } });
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

    it('will not rewrite a step that has started', async () => {
      const { service } = await created();

      await service.updateStatus(
        COMPANY,
        'task-1',
        { status: TaskStatus.IN_PROGRESS },
        JESSIKA,
      );

      await expect(
        service.update(
          COMPANY,
          'task-1',
          { assignees: [{ userId: 'yasin', role: TaskAssigneeRole.DESIGNER }] },
          AMR,
        ),
      ).rejects.toMatchObject({ response: { code: 'STEP_FLOW_STARTED' } });
    });

    it('lets the steps still ahead be changed', async () => {
      const { service, assigneeRows } = await created();

      await service.updateStatus(
        COMPANY,
        'task-1',
        { status: TaskStatus.IN_PROGRESS },
        JESSIKA,
      );

      await service.update(
        COMPANY,
        'task-1',
        {
          assignees: [
            FLOW[0],
            { userId: 'sara', role: TaskAssigneeRole.CONTENT_CREATOR },
            { userId: 'yasin', role: TaskAssigneeRole.DESIGNER },
          ],
        },
        AMR,
      );

      expect(
        [...assigneeRows]
          .sort((a, b) => (a.stepOrder ?? 0) - (b.stepOrder ?? 0))
          .map((row) => [row.stepOrder, row.userId, row.status]),
      ).toEqual([
        [1, 'jessika', 'IN_PROGRESS'],
        [2, 'sara', 'PENDING'],
        [3, 'yasin', 'PENDING'],
      ]);
    });
  });

  describe('several people on one step', () => {
    const AMR = user('amr'); // art director, creates the task
    const JESSIKA = user('jessika');
    const SARA = user('sara');
    const ALICE = user('alice');
    const ADMIN = user('admin', PlatformRole.AGENCY_ADMIN);

    /** Jessika writes and Sara films, side by side, Alice approves both; then Yasin designs. */
    const PARALLEL = [
      {
        userId: 'jessika',
        role: TaskAssigneeRole.COPYWRITER,
        stepOrder: 1,
        approverId: 'alice',
      },
      {
        userId: 'sara',
        role: TaskAssigneeRole.CONTENT_CREATOR,
        stepOrder: 1,
      },
      { userId: 'yasin', role: TaskAssigneeRole.DESIGNER, stepOrder: 2 },
    ];

    const created = async (assignees = PARALLEL) => {
      const harness = build({ createdById: AMR.id });

      await harness.service.create(
        COMPANY,
        { title: 'Launch reel', assignees },
        AMR,
      );

      harness.notified.length = 0;
      harness.activities.length = 0;

      return harness;
    };

    const statusOf = (rows: Partial<TaskAssignee>[], userId: string) =>
      rows.find((row) => row.userId === userId)?.status;

    it('tells everybody on the first step at once, and nobody after', async () => {
      const { service, assigneeRows, stored, notified } = build({
        createdById: AMR.id,
      });

      await service.create(
        COMPANY,
        { title: 'Launch reel', assignees: PARALLEL },
        AMR,
      );

      expect(
        assigneeRows.map((row) => [row.stepOrder, row.userId, row.status]),
      ).toEqual([
        [1, 'jessika', 'TODO'],
        [1, 'sara', 'TODO'],
        [2, 'yasin', 'PENDING'],
      ]);
      // The approver named on one of them is the step's, so on both.
      expect(assigneeRows.slice(0, 2).map((row) => row.approverId)).toEqual([
        'alice',
        'alice',
      ]);
      expect(stored().approverId).toBe('alice');

      expect(notified.map((n) => n.recipientUserId)).toEqual([
        'jessika',
        'sara',
      ]);
      expect(notified[0]).toMatchObject({
        type: 'TASK_ASSIGNED',
        actorUserId: AMR.id,
        message:
          '"Launch reel" is ready for you — step 1 of 2, as Copywriter, alongside 1 other',
      });
    });

    it('keeps each clock to its own person', async () => {
      const { service, assigneeRows, stored } = await created();

      await service.updateStatus(
        COMPANY,
        'task-1',
        { status: TaskStatus.IN_PROGRESS },
        SARA,
      );

      const sara = assigneeRows.find((row) => row.userId === 'sara');
      const jessika = assigneeRows.find((row) => row.userId === 'jessika');

      expect(sara?.startedAt).toBeInstanceOf(Date);
      expect(jessika?.startedAt).toBeNull();
      expect(jessika?.status).toBe('TODO');
      expect(stored().status).toBe(TaskStatus.IN_PROGRESS);
    });

    it('waits for everybody before the approver hears about it', async () => {
      const { service, assigneeRows, stored, notified, activities } =
        await created();

      await service.submitForReview(COMPANY, 'task-1', JESSIKA);

      expect(statusOf(assigneeRows, 'jessika')).toBe('SUBMITTED');
      expect(statusOf(assigneeRows, 'sara')).toBe('TODO');
      expect(stored().status).toBe(TaskStatus.IN_PROGRESS);
      // The task is now with whoever is still working on the step.
      expect(stored().assignedToId).toBe('sara');
      expect(notified).toEqual([]);
      expect(activities.map((a) => a.action)).toEqual(['STEP_WORK_SUBMITTED']);

      await service.submitForReview(COMPANY, 'task-1', SARA);

      expect(statusOf(assigneeRows, 'jessika')).toBe('IN_REVIEW');
      expect(statusOf(assigneeRows, 'sara')).toBe('IN_REVIEW');
      expect(stored().status).toBe(TaskStatus.IN_REVIEW);
      expect(notified).toEqual([
        expect.objectContaining({
          recipientUserId: 'alice',
          type: 'TASK_SUBMITTED_FOR_REVIEW',
          actorUserId: SARA.id,
          message:
            'Everybody on step 1 of "Launch reel" has submitted — it is waiting for your review',
        }),
      ]);
    });

    it('refuses a second hand-in from the same person', async () => {
      const { service } = await created();

      await service.submitForReview(COMPANY, 'task-1', JESSIKA);

      await expect(
        service.submitForReview(COMPANY, 'task-1', JESSIKA),
      ).rejects.toMatchObject({ response: { code: 'INVALID_TRANSITION' } });
    });

    it('approves the step for all of them and moves on', async () => {
      const { service, assigneeRows, stored, notified } = await created();

      await service.submitForReview(COMPANY, 'task-1', JESSIKA);
      await service.submitForReview(COMPANY, 'task-1', SARA);
      notified.length = 0;

      await service.approve(COMPANY, 'task-1', ALICE);

      expect(statusOf(assigneeRows, 'jessika')).toBe('DONE');
      expect(statusOf(assigneeRows, 'sara')).toBe('DONE');
      expect(statusOf(assigneeRows, 'yasin')).toBe('TODO');
      expect(stored().assignedToId).toBe('yasin');
      expect(notified.map((n) => [n.recipientUserId, n.type])).toEqual([
        ['jessika', 'TASK_APPROVED'],
        ['sara', 'TASK_APPROVED'],
        ['yasin', 'TASK_ASSIGNED'],
      ]);
    });

    it('can send back only the person whose part needs work', async () => {
      const { service, assigneeRows, stored, notified } = await created();

      await service.submitForReview(COMPANY, 'task-1', JESSIKA);
      await service.submitForReview(COMPANY, 'task-1', SARA);
      notified.length = 0;

      await service.requestChanges(
        COMPANY,
        'task-1',
        { note: 'Reshoot the opening', userIds: ['sara'] },
        ALICE,
      );

      expect(statusOf(assigneeRows, 'sara')).toBe('IN_PROGRESS');
      expect(statusOf(assigneeRows, 'jessika')).toBe('SUBMITTED');
      expect(stored().status).toBe(TaskStatus.IN_PROGRESS);
      expect(stored().assignedToId).toBe('sara');
      expect(notified.map((n) => n.recipientUserId)).toEqual(['sara']);

      // Sara alone hands in again, and the step is back with Alice.
      await service.submitForReview(COMPANY, 'task-1', SARA);

      expect(stored().status).toBe(TaskStatus.IN_REVIEW);
    });

    it('sends everybody back when nobody is named', async () => {
      const { service, assigneeRows } = await created();

      await service.submitForReview(COMPANY, 'task-1', JESSIKA);
      await service.submitForReview(COMPANY, 'task-1', SARA);

      await service.requestChanges(
        COMPANY,
        'task-1',
        { note: 'Both need another pass' },
        ALICE,
      );

      expect(statusOf(assigneeRows, 'sara')).toBe('IN_PROGRESS');
      expect(statusOf(assigneeRows, 'jessika')).toBe('IN_PROGRESS');
    });

    it('will not send back somebody who is not on the step', async () => {
      const { service } = await created();

      await service.submitForReview(COMPANY, 'task-1', JESSIKA);
      await service.submitForReview(COMPANY, 'task-1', SARA);

      await expect(
        service.requestChanges(
          COMPANY,
          'task-1',
          { note: 'Fix it', userIds: ['yasin'] },
          ALICE,
        ),
      ).rejects.toMatchObject({ response: { code: 'NOT_IN_STEP' } });
    });

    it('without an approver, finishes the step only once everybody is in', async () => {
      const { service, assigneeRows, notified } = await created([
        { userId: 'jessika', role: TaskAssigneeRole.COPYWRITER, stepOrder: 1 },
        {
          userId: 'sara',
          role: TaskAssigneeRole.CONTENT_CREATOR,
          stepOrder: 1,
        },
        { userId: 'yasin', role: TaskAssigneeRole.DESIGNER, stepOrder: 2 },
      ]);

      await service.submitForReview(COMPANY, 'task-1', SARA);
      expect(statusOf(assigneeRows, 'yasin')).toBe('PENDING');

      await service.submitForReview(COMPANY, 'task-1', JESSIKA);

      expect(statusOf(assigneeRows, 'jessika')).toBe('DONE');
      expect(statusOf(assigneeRows, 'sara')).toBe('DONE');
      expect(statusOf(assigneeRows, 'yasin')).toBe('TODO');
      expect(notified.map((n) => n.recipientUserId)).toEqual(['yasin']);
    });

    it("lets nobody move somebody else's part", async () => {
      const { service } = await created();

      await expect(
        service.submitForReview(COMPANY, 'task-1', SARA, {
          onBehalfOfUserId: 'jessika',
        }),
      ).rejects.toMatchObject({ response: { code: 'NOT_YOUR_STEP' } });
    });

    it('makes an admin say whose part, when it could be several', async () => {
      const { service, assigneeRows } = await created();

      await expect(
        service.submitForReview(COMPANY, 'task-1', ADMIN),
      ).rejects.toMatchObject({
        response: {
          code: 'STEP_ASSIGNEE_REQUIRED',
          userIds: ['jessika', 'sara'],
        },
      });

      await service.submitForReview(COMPANY, 'task-1', ADMIN, {
        onBehalfOfUserId: 'sara',
      });

      expect(statusOf(assigneeRows, 'sara')).toBe('SUBMITTED');
    });

    it('refuses a flow numbered only in places', async () => {
      const { service } = build();

      await expect(
        service.create(
          COMPANY,
          {
            title: 'Half numbered',
            assignees: [
              {
                userId: 'jessika',
                role: TaskAssigneeRole.COPYWRITER,
                stepOrder: 1,
              },
              { userId: 'sara', role: TaskAssigneeRole.CONTENT_CREATOR },
            ],
          },
          AMR,
        ),
      ).rejects.toMatchObject({ response: { code: 'STEP_ORDER_REQUIRED' } });
    });

    it('refuses two approvers on one step', async () => {
      const { service } = build();

      await expect(
        service.create(
          COMPANY,
          {
            title: 'Two approvers',
            assignees: [
              {
                userId: 'jessika',
                role: TaskAssigneeRole.COPYWRITER,
                stepOrder: 1,
                approverId: 'alice',
              },
              {
                userId: 'sara',
                role: TaskAssigneeRole.CONTENT_CREATOR,
                stepOrder: 1,
                approverId: 'omar',
              },
            ],
          },
          AMR,
        ),
      ).rejects.toMatchObject({ response: { code: 'STEP_APPROVER_CONFLICT' } });
    });

    it('refuses the same person twice on one step', async () => {
      const { service } = build();

      await expect(
        service.create(
          COMPANY,
          {
            title: 'Twice on a step',
            assignees: [
              {
                userId: 'sara',
                role: TaskAssigneeRole.COPYWRITER,
                stepOrder: 1,
              },
              {
                userId: 'sara',
                role: TaskAssigneeRole.CONTENT_CREATOR,
                stepOrder: 1,
              },
            ],
          },
          AMR,
        ),
      ).rejects.toMatchObject({ response: { code: 'DUPLICATE_ASSIGNEE' } });
    });

    it('closes up the numbers it is sent', async () => {
      const { service, assigneeRows } = build();

      await service.create(
        COMPANY,
        {
          title: 'Gaps',
          assignees: [
            { userId: 'yasin', role: TaskAssigneeRole.DESIGNER, stepOrder: 7 },
            {
              userId: 'jessika',
              role: TaskAssigneeRole.COPYWRITER,
              stepOrder: 3,
            },
          ],
        },
        AMR,
      );

      expect(assigneeRows.map((row) => [row.userId, row.stepOrder])).toEqual([
        ['jessika', 1],
        ['yasin', 2],
      ]);
    });

    it('adds somebody to the live step and tells only them', async () => {
      const { service, assigneeRows, notified } = await created();

      await service.updateStatus(
        COMPANY,
        'task-1',
        { status: TaskStatus.IN_PROGRESS },
        JESSIKA,
      );
      notified.length = 0;

      await service.update(
        COMPANY,
        'task-1',
        {
          assignees: [
            ...PARALLEL.slice(0, 2),
            {
              userId: 'omar',
              role: TaskAssigneeRole.SOCIAL_MEDIA_MANAGER,
              stepOrder: 1,
            },
            PARALLEL[2],
          ],
        },
        AMR,
      );

      expect(statusOf(assigneeRows, 'omar')).toBe('TODO');
      expect(statusOf(assigneeRows, 'jessika')).toBe('IN_PROGRESS');
      expect(notified.map((n) => n.recipientUserId)).toEqual(['omar']);
      expect(notified[0]).toMatchObject({
        message:
          '"Launch reel" is ready for you — step 1 of 2, as Social Media Manager, alongside 2 others',
      });
    });

    it('will not take somebody off the live step once they started', async () => {
      const { service } = await created();

      await service.updateStatus(
        COMPANY,
        'task-1',
        { status: TaskStatus.IN_PROGRESS },
        JESSIKA,
      );

      await expect(
        service.update(
          COMPANY,
          'task-1',
          { assignees: [PARALLEL[1], PARALLEL[2]] },
          AMR,
        ),
      ).rejects.toMatchObject({ response: { code: 'STEP_FLOW_STARTED' } });
    });

    it('moves the step on when the only person left working is taken off', async () => {
      const { service, assigneeRows, stored, notified } = await created();

      await service.submitForReview(COMPANY, 'task-1', JESSIKA);
      notified.length = 0;

      await service.update(
        COMPANY,
        'task-1',
        {
          assignees: [{ ...PARALLEL[0] }, PARALLEL[2]],
        },
        AMR,
      );

      expect(assigneeRows.some((row) => row.userId === 'sara')).toBe(false);
      expect(statusOf(assigneeRows, 'jessika')).toBe('IN_REVIEW');
      expect(stored().status).toBe(TaskStatus.IN_REVIEW);
      expect(notified.map((n) => n.recipientUserId)).toEqual(['alice']);
    });
  });
});
