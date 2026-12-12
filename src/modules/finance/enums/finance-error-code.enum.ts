/** Stable codes in the body of finance 4xx responses. Switch on these. */
export enum FinanceErrorCode {
  FINANCE_FORBIDDEN = 'FINANCE_FORBIDDEN',
  OUT_OF_SCOPE = 'OUT_OF_SCOPE',
  STALE_VERSION = 'STALE_VERSION',
  INVALID_AMOUNT = 'INVALID_AMOUNT',
  INVALID_CURRENCY = 'INVALID_CURRENCY',
  INVALID_UNIT = 'INVALID_UNIT',
  INVALID_TIMEZONE = 'INVALID_TIMEZONE',
  DUPLICATE_CODE = 'DUPLICATE_CODE',
  DUPLICATE_ACTIVE_CASHBOX = 'DUPLICATE_ACTIVE_CASHBOX',
  IN_USE = 'IN_USE',
  OPENING_ALREADY_APPROVED = 'OPENING_ALREADY_APPROVED',
  SELF_APPROVAL = 'SELF_APPROVAL',
  SELF_ASSIGNMENT = 'SELF_ASSIGNMENT',
  NOT_AN_EMPLOYEE = 'NOT_AN_EMPLOYEE',
  DUPLICATE_ASSIGNMENT = 'DUPLICATE_ASSIGNMENT',
  PERIOD_EXISTS = 'PERIOD_EXISTS',
  PERIOD_NOT_OPEN = 'PERIOD_NOT_OPEN',
  INVALID_MAPPING = 'INVALID_MAPPING',
  /** OD-14: the target role is outside the caller's authority. */
  ROLE_NOT_MANAGEABLE = 'ROLE_NOT_MANAGEABLE',
  /** OD-14: General Manager is granted for every unit, never one. */
  INVALID_GM_SCOPE = 'INVALID_GM_SCOPE',
  /** OD-14: revoking the last active global General Manager. */
  LAST_GENERAL_MANAGER = 'LAST_GENERAL_MANAGER',
  /** OD-11: deactivation/reactivation needs obligation checks not yet delivered. */
  LIFECYCLE_CHECKS_UNAVAILABLE = 'LIFECYCLE_CHECKS_UNAVAILABLE',
  /** OD-11: a cashbox whose opening was never approved cannot be activated this way. */
  OPENING_NOT_APPROVED = 'OPENING_NOT_APPROVED',
  /** The record is not in a state that allows this action. */
  INVALID_STATE = 'INVALID_STATE',
}
