/**
 * The single task type from before types became a multi-select. Kept only so
 * the old `task_type` column still maps and a client still sending `taskType`
 * keeps working for one release. New code reads `Task.taskTypes`.
 */
export enum LegacyTaskType {
  COPYWRITING = 'COPYWRITING',
  DESIGN = 'DESIGN',
  CLIENT_REVIEW = 'CLIENT_REVIEW',
  FOLLOW_UP = 'FOLLOW_UP',
  PUBLISHING = 'PUBLISHING',
  REPORTING = 'REPORTING',
  GENERAL = 'GENERAL',
}
