import { TaskAssignee } from '../tasks/entities/task-assignee.entity';
import { Task } from '../tasks/entities/task.entity';
import { User } from '../users/entities/user.entity';
import { Notification } from './entities/notification.entity';
import { NotificationEntityType } from './enums/notification-entity-type.enum';
import { NotificationType } from './enums/notification-type.enum';
import { NotificationsService } from './notifications.service';

/**
 * The bell names the people a task notification is about — who created the
 * task, who it is with now, who did the thing — without the frontend asking
 * for each one.
 */
describe('NotificationsService', () => {
  const ME = {
    id: 'yasin',
    email: 'yasin@example.com',
    fullName: 'Yasin',
    platformRole: 'USER',
  } as never;

  const build = (input: {
    notifications: Partial<Notification>[];
    tasks?: Partial<Task>[];
    liveRows?: Partial<TaskAssignee>[];
    users?: Partial<User>[];
  }) => {
    const queries: string[] = [];
    const saved: Partial<Notification>[] = [];

    const repositoryFor = (entity: unknown) => {
      const rows =
        entity === Task
          ? (input.tasks ?? [])
          : entity === TaskAssignee
            ? (input.liveRows ?? [])
            : (input.users ?? []);

      return {
        find: () => {
          queries.push(
            entity === Task
              ? 'tasks'
              : entity === TaskAssignee
                ? 'steps'
                : 'users',
          );

          return Promise.resolve(rows);
        },
      };
    };

    const repository = {
      create: (row: Partial<Notification>) => row,
      save: (row: Partial<Notification> | Partial<Notification>[]) => {
        saved.push(...(Array.isArray(row) ? row : [row]));

        return Promise.resolve(row);
      },
      findAndCount: () =>
        Promise.resolve([input.notifications, input.notifications.length]),
      findOne: () => Promise.resolve(input.notifications[0] ?? null),
      manager: { getRepository: repositoryFor },
    };

    const preferences = { findMutedTypes: () => Promise.resolve([]) };

    return {
      service: new NotificationsService(
        repository as never,
        preferences as never,
      ),
      queries,
      saved,
    };
  };

  const taskNotification = (overrides: Partial<Notification> = {}) =>
    ({
      id: 'n-1',
      recipientUserId: 'yasin',
      type: NotificationType.TASK_ASSIGNED,
      entityType: NotificationEntityType.TASK,
      entityId: 'task-1',
      actorUserId: 'amr',
      metadata: {},
      readAt: null,
      ...overrides,
    }) as Partial<Notification>;

  const people = [
    { id: 'amr', fullName: 'Amr Art' },
    { id: 'jessika', fullName: 'Jessika AM' },
    { id: 'sara', fullName: 'Sara Content' },
  ];

  it('stores who did it', async () => {
    const { service, saved } = build({ notifications: [] });

    await service.create({
      recipientUserId: 'yasin',
      actorUserId: 'amr',
      type: NotificationType.TASK_ASSIGNED,
      title: 'Your turn',
      message: 'Go',
    });

    await service.createMany([
      {
        recipientUserId: 'yasin',
        type: NotificationType.REVIEW_WAITING_24H,
        title: 'Reminder',
        message: 'Still waiting',
      },
    ]);

    expect(saved.map((row) => row.actorUserId)).toEqual(['amr', null]);
  });

  it('names creator, current people and actor, in three queries for the page', async () => {
    const { service, queries } = build({
      notifications: [taskNotification(), taskNotification({ id: 'n-2' })],
      tasks: [
        {
          id: 'task-1',
          title: 'Launch reel',
          status: 'IN_PROGRESS' as never,
          createdById: 'amr',
          assignedToId: 'jessika',
        },
      ],
      liveRows: [
        {
          taskId: 'task-1',
          userId: 'jessika',
          role: 'COPYWRITER' as never,
          status: 'IN_PROGRESS' as never,
          stepOrder: 1,
        },
        {
          taskId: 'task-1',
          userId: 'sara',
          role: 'CONTENT_CREATOR' as never,
          status: 'SUBMITTED' as never,
          stepOrder: 1,
        },
      ],
      users: people,
    });

    const page = await service.findMine(ME, {});

    expect(queries).toEqual(['tasks', 'steps', 'users']);
    expect(page.items[0]).toMatchObject({
      actionBy: { id: 'amr', fullName: 'Amr Art' },
      createdBy: { id: 'amr', fullName: 'Amr Art' },
      assignedTo: { id: 'jessika', fullName: 'Jessika AM' },
      currentAssignees: [
        {
          id: 'jessika',
          fullName: 'Jessika AM',
          role: 'COPYWRITER',
          status: 'IN_PROGRESS',
          stepOrder: 1,
        },
        {
          id: 'sara',
          fullName: 'Sara Content',
          role: 'CONTENT_CREATOR',
          status: 'SUBMITTED',
          stepOrder: 1,
        },
      ],
      task: { id: 'task-1', title: 'Launch reel', status: 'IN_PROGRESS' },
    });
  });

  it('falls back to the one assignee of a task without steps', async () => {
    const { service } = build({
      notifications: [taskNotification()],
      tasks: [
        {
          id: 'task-1',
          title: 'Call the client',
          status: 'TODO' as never,
          createdById: 'amr',
          assignedToId: 'jessika',
        },
      ],
      users: people,
    });

    const page = await service.findMine(ME, {});

    expect(page.items[0].currentAssignees).toEqual([
      {
        id: 'jessika',
        fullName: 'Jessika AM',
        role: null,
        status: 'TODO',
        stepOrder: null,
      },
    ]);
  });

  it('keeps older notifications working: no actor recorded, no actor shown', async () => {
    const { service } = build({
      notifications: [taskNotification({ actorUserId: null })],
      tasks: [
        {
          id: 'task-1',
          title: 'Old task',
          status: 'DONE' as never,
          createdById: 'amr',
          assignedToId: null,
        },
      ],
      users: people,
    });

    const page = await service.findMine(ME, {});

    expect(page.items[0]).toMatchObject({
      actionBy: null,
      createdBy: { id: 'amr' },
      assignedTo: null,
      currentAssignees: [],
    });
  });

  it('leaves the task fields empty on notifications about something else', async () => {
    const { service, queries } = build({
      notifications: [
        {
          id: 'n-3',
          recipientUserId: 'yasin',
          type: NotificationType.LEAD_ASSIGNED,
          entityType: NotificationEntityType.LEAD,
          entityId: 'lead-1',
          actorUserId: 'amr',
        },
      ],
      users: people,
    });

    const page = await service.findMine(ME, {});

    expect(queries).toEqual(['users']);
    expect(page.items[0]).toMatchObject({
      actionBy: { id: 'amr', fullName: 'Amr Art' },
      createdBy: null,
      assignedTo: null,
      currentAssignees: [],
      task: null,
    });
  });

  it('marking one read returns it with the same people', async () => {
    const { service } = build({
      notifications: [taskNotification()],
      tasks: [
        {
          id: 'task-1',
          title: 'Launch reel',
          status: 'TODO' as never,
          createdById: 'amr',
          assignedToId: 'jessika',
        },
      ],
      users: people,
    });

    const read = await service.markAsRead(ME, 'n-1');

    expect(read.readAt).toBeInstanceOf(Date);
    expect(read.createdBy).toEqual({ id: 'amr', fullName: 'Amr Art' });
  });
});
