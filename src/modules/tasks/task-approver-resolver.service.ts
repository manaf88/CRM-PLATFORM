import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { MembershipsService } from '../memberships/memberships.service';
import { ResponsibilityArea } from '../responsibilities/entities/responsibility-area.entity';
import { ResponsibilityAssignment } from '../responsibilities/entities/responsibility-assignment.entity';
import { ResponsibilityType } from '../responsibilities/enums/responsibility-type.enum';
import {
  ServiceAreaDefinition,
  ServiceAreaKey,
  findServiceArea,
} from '../responsibilities/service-area-catalogue';
import { TaskType } from './enums/task-type.enum';

/**
 * Why a resolution ended the way it did. The picker in the frontend shows a
 * different thing for each, so the reason travels with the answer instead of
 * every caller re-deriving it from `approverId === null`.
 */
export type ApproverResolutionReason =
  | 'RESOLVED'
  | 'UNMAPPED_TASK_TYPE'
  | 'NO_MATCHING_AREA'
  | 'NO_APPROVER_IN_AREA'
  | 'MULTIPLE_APPROVERS';

export type ResolvedArea = {
  taskType: TaskType;
  areaId: string;
  areaName: string;
  /** Active members holding the requested responsibility in this area. */
  userIds: string[];
};

export type ApproverResolution = {
  taskTypes: TaskType[];
  approverId: string | null;
  reason: ApproverResolutionReason;
  /** One entry per task type that found an area on this client. */
  areas: ResolvedArea[];
  /** Everyone holding TO_APPROVE across those areas, for the "pick one" case. */
  candidateUserIds: string[];
};

/**
 * Task type → service area. Every type except OTHER has an area of the same
 * name; OTHER has none, because "other" is not a place anybody is responsible
 * for.
 */
const TASK_TYPE_AREA: Partial<Record<TaskType, ServiceAreaKey>> = {
  [TaskType.PLAN]: ServiceAreaKey.PLAN,
  [TaskType.DESIGN]: ServiceAreaKey.DESIGN,
  [TaskType.CAPTIONS]: ServiceAreaKey.CAPTIONS,
  [TaskType.REELS]: ServiceAreaKey.REELS,
  [TaskType.PHOTO_SHOOT]: ServiceAreaKey.PHOTO_SHOOT,
  [TaskType.IT]: ServiceAreaKey.IT,
  [TaskType.OPERATIONS]: ServiceAreaKey.OPERATIONS,
  [TaskType.PR]: ServiceAreaKey.PR,
};

/**
 * Reads the responsibility matrix for a task: who approves it, and who
 * supervises it.
 *
 * Areas are matched on their stable `areaKey` first — which is what the
 * area-name dropdown sets — and only for older areas without a key, on the
 * known spellings of that area's name in English and Arabic.
 */
@Injectable()
export class TaskApproverResolverService {
  private readonly logger = new Logger(TaskApproverResolverService.name);

  constructor(
    @InjectRepository(ResponsibilityArea)
    private readonly areasRepository: Repository<ResponsibilityArea>,

    @InjectRepository(ResponsibilityAssignment)
    private readonly assignmentsRepository: Repository<ResponsibilityAssignment>,

    private readonly membershipsService: MembershipsService,
  ) {}

  /**
   * Who approves this work for this client, according to the matrix.
   *
   * A task with several types may touch several areas. If they all point at
   * the same single person, that is the approver; anything else — nobody, or
   * two different people — comes back as null with the reason, and the caller
   * carries on without one. Never throws, never guesses.
   */
  async resolve(
    companyId: string,
    taskTypes: TaskType[],
  ): Promise<ApproverResolution> {
    const types = [...new Set(taskTypes)];

    const result = (
      reason: ApproverResolutionReason,
      areas: ResolvedArea[] = [],
      approverId: string | null = null,
    ): ApproverResolution => ({
      taskTypes: types,
      approverId,
      reason,
      areas,
      candidateUserIds: [...new Set(areas.flatMap((area) => area.userIds))],
    });

    if (!types.some((type) => TASK_TYPE_AREA[type])) {
      return result('UNMAPPED_TASK_TYPE');
    }

    const areas = await this.findHolders(
      companyId,
      types,
      ResponsibilityType.TO_APPROVE,
    );

    if (areas.length === 0) {
      return result('NO_MATCHING_AREA');
    }

    const candidates = [...new Set(areas.flatMap((area) => area.userIds))];

    if (candidates.length === 0) {
      return result('NO_APPROVER_IN_AREA', areas);
    }

    if (candidates.length > 1) {
      // Two people approve the work this task touches. Picking one would be a
      // coin toss, so the task is created without an approver and the
      // frontend asks.
      return result('MULTIPLE_APPROVERS', areas);
    }

    return result('RESOLVED', areas, candidates[0]);
  }

  /**
   * Resolution used at task creation: the id when there is exactly one, null
   * for every other outcome. A lookup that fails must never fail the create.
   */
  async resolveApproverId(
    companyId: string,
    taskTypes: TaskType[],
  ): Promise<string | null> {
    try {
      const resolution = await this.resolve(companyId, taskTypes);

      return resolution.approverId;
    } catch (error) {
      this.logger.error(
        `Approver resolution failed for company ${companyId} / ${taskTypes.join(',')}`,
        error instanceof Error ? error.stack : String(error),
      );

      return null;
    }
  }

  /**
   * Everyone holding TO_SUPERVISE on the areas this task touches. Unlike the
   * approver there is no "exactly one" rule: every supervisor is told.
   */
  async resolveSupervisorIds(
    companyId: string,
    taskTypes: TaskType[],
  ): Promise<string[]> {
    try {
      const areas = await this.findHolders(
        companyId,
        taskTypes,
        ResponsibilityType.TO_SUPERVISE,
      );

      return [...new Set(areas.flatMap((area) => area.userIds))];
    } catch (error) {
      this.logger.error(
        `Supervisor resolution failed for company ${companyId}`,
        error instanceof Error ? error.stack : String(error),
      );

      return [];
    }
  }

  /**
   * For each task type with an area on this client, the active members who
   * hold the given responsibility there.
   */
  private async findHolders(
    companyId: string,
    taskTypes: TaskType[],
    responsibility: ResponsibilityType,
  ): Promise<ResolvedArea[]> {
    const resolved: ResolvedArea[] = [];

    for (const taskType of [...new Set(taskTypes)]) {
      const definition = findServiceArea(TASK_TYPE_AREA[taskType]);

      if (!definition) {
        continue;
      }

      const area = await this.findArea(companyId, definition);

      if (!area) {
        continue;
      }

      const assignments = await this.assignmentsRepository.find({
        where: {
          companyId,
          areaId: area.id,
          type: responsibility,
        },
      });

      const memberIds = [
        ...new Set(assignments.map((assignment) => assignment.memberUserId)),
      ];

      resolved.push({
        taskType,
        areaId: area.id,
        areaName: area.name,
        userIds: await this.keepActiveMembers(companyId, memberIds),
      });
    }

    return resolved;
  }

  /**
   * Somebody who has left the client still sits in the matrix until an admin
   * tidies it up; they must not be handed new work or new notifications.
   */
  private async keepActiveMembers(
    companyId: string,
    userIds: string[],
  ): Promise<string[]> {
    const active: string[] = [];

    for (const userId of userIds) {
      if (
        await this.membershipsService.existsActiveMembership(userId, companyId)
      ) {
        active.push(userId);
      }
    }

    return active;
  }

  private async findArea(
    companyId: string,
    definition: ServiceAreaDefinition,
  ): Promise<ResponsibilityArea | null> {
    const byKey = await this.areasRepository.findOne({
      where: {
        companyId,
        areaKey: definition.key,
        isActive: true,
      },
    });

    if (byKey) {
      return byKey;
    }

    const names = [
      ...new Set(
        [definition.name, definition.nameAr, ...definition.aliases].map(
          (name) => name.trim().toLowerCase(),
        ),
      ),
    ];

    return (
      this.areasRepository
        .createQueryBuilder('area')
        .where('area.companyId = :companyId', { companyId })
        .andWhere('area.isActive = true')
        // Only areas nobody has keyed yet: a keyed area answers to its key.
        .andWhere('area.areaKey IS NULL')
        .andWhere('LOWER(TRIM(area.name)) IN (:...names)', { names })
        .orderBy('area.sortOrder', 'ASC')
        .addOrderBy('area.createdAt', 'ASC')
        .getOne()
    );
  }
}
