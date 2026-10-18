import { MembershipsService } from '../memberships/memberships.service';
import { ResponsibilityArea } from '../responsibilities/entities/responsibility-area.entity';
import { ResponsibilityAssignment } from '../responsibilities/entities/responsibility-assignment.entity';
import { ResponsibilityType } from '../responsibilities/enums/responsibility-type.enum';
import { TaskType } from './enums/task-type.enum';
import { TaskApproverResolverService } from './task-approver-resolver.service';

/**
 * The matrix lookup is the part of the flow nobody sees fail: when it cannot
 * find the area or cannot pick between two people it answers "no approver" and
 * the task is created anyway. These tests pin down which outcome is which, so
 * a silent null always has a named reason behind it.
 */
describe('TaskApproverResolverService', () => {
  const COMPANY = 'company-1';

  type Area = Partial<ResponsibilityArea>;
  type Assignment = Partial<ResponsibilityAssignment>;

  /**
   * `areasByKey` answers the keyed lookup; `areaByName` the fallback for old
   * areas with no key. Assignments are filtered by area and type like the
   * real query.
   */
  const build = (options: {
    areasByKey?: Record<string, Area>;
    areaByName?: Area | null;
    assignments?: Assignment[];
    activeUserIds?: string[];
    areaFindOneError?: Error;
  }) => {
    const nameQueryParameters: Record<string, unknown>[] = [];

    const queryBuilder = {
      where: () => queryBuilder,
      andWhere: (_sql: string, parameters?: Record<string, unknown>) => {
        if (parameters) {
          nameQueryParameters.push(parameters);
        }

        return queryBuilder;
      },
      orderBy: () => queryBuilder,
      addOrderBy: () => queryBuilder,
      getOne: () => Promise.resolve(options.areaByName ?? null),
    };

    const areasRepository = {
      findOne: (query: { where: { areaKey: string } }) => {
        if (options.areaFindOneError) {
          return Promise.reject(options.areaFindOneError);
        }

        return Promise.resolve(
          options.areasByKey?.[query.where.areaKey] ?? null,
        );
      },
      createQueryBuilder: () => queryBuilder,
    };

    const assignmentsRepository = {
      find: (query: { where: { areaId: string; type: ResponsibilityType } }) =>
        Promise.resolve(
          (options.assignments ?? []).filter(
            (assignment) =>
              assignment.areaId === query.where.areaId &&
              assignment.type === query.where.type,
          ),
        ),
    };

    const membershipsService = {
      existsActiveMembership: (userId: string) =>
        Promise.resolve((options.activeUserIds ?? []).includes(userId)),
    };

    const service = new TaskApproverResolverService(
      areasRepository as never,
      assignmentsRepository as never,
      membershipsService as unknown as MembershipsService,
    );

    return { service, nameQueryParameters };
  };

  const holds = (
    memberUserId: string,
    areaId: string,
    type = ResponsibilityType.TO_APPROVE,
  ): Assignment => ({ memberUserId, areaId, type });

  const DESIGN_AREA = { id: 'design-area', name: 'Design' };
  const REELS_AREA = { id: 'reels-area', name: 'Reels' };

  it('does not look anywhere for OTHER alone', async () => {
    const { service } = build({});

    const resolution = await service.resolve(COMPANY, [TaskType.OTHER]);

    expect(resolution.reason).toBe('UNMAPPED_TASK_TYPE');
    expect(resolution.approverId).toBeNull();
  });

  it('reports the missing area rather than throwing', async () => {
    const { service } = build({ areaByName: null });

    const resolution = await service.resolve(COMPANY, [TaskType.DESIGN]);

    expect(resolution.reason).toBe('NO_MATCHING_AREA');
    expect(resolution.approverId).toBeNull();
  });

  it('names the single approver held in the area', async () => {
    const { service } = build({
      areasByKey: { DESIGN: DESIGN_AREA },
      assignments: [holds('omar', 'design-area')],
      activeUserIds: ['omar'],
    });

    const resolution = await service.resolve(COMPANY, [TaskType.DESIGN]);

    expect(resolution).toMatchObject({
      approverId: 'omar',
      reason: 'RESOLVED',
      areas: [{ taskType: TaskType.DESIGN, areaId: 'design-area' }],
    });
  });

  it('names one approver when several types all point at the same person', async () => {
    const { service } = build({
      areasByKey: { DESIGN: DESIGN_AREA, REELS: REELS_AREA },
      assignments: [holds('omar', 'design-area'), holds('omar', 'reels-area')],
      activeUserIds: ['omar'],
    });

    const resolution = await service.resolve(COMPANY, [
      TaskType.DESIGN,
      TaskType.REELS,
    ]);

    expect(resolution.approverId).toBe('omar');
    expect(resolution.areas).toHaveLength(2);
  });

  it('refuses to pick when the types point at different approvers', async () => {
    const { service } = build({
      areasByKey: { DESIGN: DESIGN_AREA, REELS: REELS_AREA },
      assignments: [holds('omar', 'design-area'), holds('lina', 'reels-area')],
      activeUserIds: ['omar', 'lina'],
    });

    const resolution = await service.resolve(COMPANY, [
      TaskType.DESIGN,
      TaskType.REELS,
    ]);

    expect(resolution.approverId).toBeNull();
    expect(resolution.reason).toBe('MULTIPLE_APPROVERS');
    expect(resolution.candidateUserIds).toEqual(['omar', 'lina']);
  });

  it('ignores an approver who has left the client', async () => {
    const { service } = build({
      areasByKey: { DESIGN: DESIGN_AREA },
      assignments: [holds('omar', 'design-area')],
      activeUserIds: [],
    });

    const resolution = await service.resolve(COMPANY, [TaskType.DESIGN]);

    expect(resolution.approverId).toBeNull();
    expect(resolution.reason).toBe('NO_APPROVER_IN_AREA');
  });

  it('falls back to known names, in Arabic too, for an area with no key', async () => {
    const { service, nameQueryParameters } = build({
      areaByName: { id: 'area-9', name: 'تصميم' },
      assignments: [holds('omar', 'area-9')],
      activeUserIds: ['omar'],
    });

    const resolution = await service.resolve(COMPANY, [TaskType.DESIGN]);

    expect(resolution).toMatchObject({
      approverId: 'omar',
      reason: 'RESOLVED',
    });

    const names = nameQueryParameters.find(
      (parameters) => 'names' in parameters,
    )?.names as string[];

    expect(names).toContain('design');
    expect(names).toContain('تصميم');
  });

  it('never fails a task creation when the lookup blows up', async () => {
    const { service } = build({
      areaFindOneError: new Error('connection reset'),
    });

    await expect(
      service.resolveApproverId(COMPANY, [TaskType.DESIGN]),
    ).resolves.toBeNull();
  });

  describe('supervisors', () => {
    it('returns every TO_SUPERVISE holder, not just one', async () => {
      const { service } = build({
        areasByKey: { DESIGN: DESIGN_AREA },
        assignments: [
          holds('omar', 'design-area', ResponsibilityType.TO_SUPERVISE),
          holds('sara', 'design-area', ResponsibilityType.TO_SUPERVISE),
          // An approver is not a supervisor.
          holds('lina', 'design-area', ResponsibilityType.TO_APPROVE),
        ],
        activeUserIds: ['omar', 'sara', 'lina'],
      });

      await expect(
        service.resolveSupervisorIds(COMPANY, [TaskType.DESIGN]),
      ).resolves.toEqual(['omar', 'sara']);
    });

    it('answers an empty list instead of throwing', async () => {
      const { service } = build({
        areaFindOneError: new Error('connection reset'),
      });

      await expect(
        service.resolveSupervisorIds(COMPANY, [TaskType.DESIGN]),
      ).resolves.toEqual([]);
    });
  });
});
