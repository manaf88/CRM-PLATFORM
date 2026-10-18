/**
 * What kind of work a task is. A task may be several at once — a reel that
 * needs a shoot and captions is all three.
 *
 * OTHER carries its own wording in `customTaskType`.
 */
export enum TaskType {
  PLAN = 'PLAN',
  DESIGN = 'DESIGN',
  CAPTIONS = 'CAPTIONS',
  REELS = 'REELS',
  PHOTO_SHOOT = 'PHOTO_SHOOT',
  IT = 'IT',
  OPERATIONS = 'OPERATIONS',
  PR = 'PR',
  OTHER = 'OTHER',
}
