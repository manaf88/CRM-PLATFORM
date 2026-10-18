import { LegacyTaskType } from './enums/legacy-task-type.enum';
import { TaskType } from './enums/task-type.enum';

export type TaskTypeSelection = {
  taskTypes: TaskType[];
  customTaskType: string | null;
};

/**
 * How an old single task type reads in the new list. Copy became Captions and
 * Design stayed Design; everything else becomes Other with its old name as the
 * wording, so nothing a person typed or chose is lost. The migration uses the
 * same table.
 */
export const LEGACY_TASK_TYPE_MAP: Record<LegacyTaskType, TaskTypeSelection> = {
  [LegacyTaskType.COPYWRITING]: {
    taskTypes: [TaskType.CAPTIONS],
    customTaskType: null,
  },
  [LegacyTaskType.DESIGN]: {
    taskTypes: [TaskType.DESIGN],
    customTaskType: null,
  },
  [LegacyTaskType.CLIENT_REVIEW]: {
    taskTypes: [TaskType.OTHER],
    customTaskType: 'Client review',
  },
  [LegacyTaskType.FOLLOW_UP]: {
    taskTypes: [TaskType.OTHER],
    customTaskType: 'Follow up',
  },
  [LegacyTaskType.PUBLISHING]: {
    taskTypes: [TaskType.OTHER],
    customTaskType: 'Publishing',
  },
  [LegacyTaskType.REPORTING]: {
    taskTypes: [TaskType.OTHER],
    customTaskType: 'Reporting',
  },
  [LegacyTaskType.GENERAL]: {
    taskTypes: [TaskType.OTHER],
    customTaskType: 'General',
  },
};

/**
 * Reads a single `taskType` from a client that has not moved to `taskTypes`
 * yet. Accepts both the old values and the new ones. Null when the value is
 * neither.
 */
export function selectionFromLegacyTaskType(
  value: string,
): TaskTypeSelection | null {
  if ((Object.values(TaskType) as string[]).includes(value)) {
    return { taskTypes: [value as TaskType], customTaskType: null };
  }

  if ((Object.values(LegacyTaskType) as string[]).includes(value)) {
    return LEGACY_TASK_TYPE_MAP[value as LegacyTaskType];
  }

  return null;
}
