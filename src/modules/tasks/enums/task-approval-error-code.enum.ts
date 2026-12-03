/**
 * Error codes returned in the body of the approval endpoints' 4xx responses.
 *
 * The rest of the API answers with Nest's default `{ statusCode, message }`,
 * which the frontend can only match on by string. The approval flow has
 * branches the UI must react to differently ("pick an approver" vs "somebody
 * beat you to it"), so those carry a stable code alongside the message.
 */
export enum TaskApprovalErrorCode {
  APPROVER_REQUIRED = 'APPROVER_REQUIRED',
  INVALID_TRANSITION = 'INVALID_TRANSITION',
  REVIEW_ACTIONS_ONLY = 'REVIEW_ACTIONS_ONLY',
  REVIEW_NOTE_REQUIRED = 'REVIEW_NOTE_REQUIRED',
  PREVIOUS_STAGE_OPEN = 'PREVIOUS_STAGE_OPEN',
  SEQUENCE_TAKEN = 'SEQUENCE_TAKEN',
  SEQUENCE_NEEDS_POST = 'SEQUENCE_NEEDS_POST',
  CUSTOM_TASK_TYPE_REQUIRED = 'CUSTOM_TASK_TYPE_REQUIRED',
  UNKNOWN_TASK_TYPE = 'UNKNOWN_TASK_TYPE',
  TASK_IS_DRAFT = 'TASK_IS_DRAFT',
  NOT_A_DRAFT = 'NOT_A_DRAFT',
  ASSIGNEE_NOT_A_MEMBER = 'ASSIGNEE_NOT_A_MEMBER',
  DUPLICATE_ASSIGNEE = 'DUPLICATE_ASSIGNEE',
  NOT_YOUR_STEP = 'NOT_YOUR_STEP',
  STEP_FLOW_ONLY = 'STEP_FLOW_ONLY',
  STEP_FLOW_STARTED = 'STEP_FLOW_STARTED',
  STEP_ORDER_REQUIRED = 'STEP_ORDER_REQUIRED',
  STEP_APPROVER_CONFLICT = 'STEP_APPROVER_CONFLICT',
  STEP_ASSIGNEE_REQUIRED = 'STEP_ASSIGNEE_REQUIRED',
  NOT_IN_STEP = 'NOT_IN_STEP',
  CANCEL_NOT_ALLOWED = 'CANCEL_NOT_ALLOWED',
}
