/**
 * Where one person's step stands in a task's flow.
 *
 * PENDING      not reached yet — an earlier step is still open; they have
 *              not been told about the task
 * TODO         it is their turn; they have been told, nothing started
 * IN_PROGRESS  they are working on it — their own clock is running
 * IN_REVIEW    handed to this step's approver
 * DONE         finished (and approved, if the step had an approver)
 */
export enum TaskStepStatus {
  PENDING = 'PENDING',
  TODO = 'TODO',
  IN_PROGRESS = 'IN_PROGRESS',
  IN_REVIEW = 'IN_REVIEW',
  DONE = 'DONE',
}
