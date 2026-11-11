/**
 * Where one person's part of a step stands in a task's flow.
 *
 * PENDING      not reached yet — an earlier step is still open; they have
 *              not been told about the task
 * TODO         it is their turn; they have been told, nothing started
 * IN_PROGRESS  they are working on it — their own clock is running
 * SUBMITTED    they handed their part in; the step waits for the others on
 *              it. Never seen on a step with one person: their submit moves
 *              the whole step on at once.
 * IN_REVIEW    everybody on the step submitted; it is with the approver
 * DONE         finished (and approved, if the step had an approver)
 *
 * A step as a whole uses the same words, except SUBMITTED: it is TODO while
 * nobody has started, IN_PROGRESS once anybody has, IN_REVIEW and DONE when
 * everybody on it is.
 */
export enum TaskStepStatus {
  PENDING = 'PENDING',
  TODO = 'TODO',
  IN_PROGRESS = 'IN_PROGRESS',
  SUBMITTED = 'SUBMITTED',
  IN_REVIEW = 'IN_REVIEW',
  DONE = 'DONE',
}
