/**
 * Everything the finance module checks, one action per decision. Guards ask
 * for actions, never for roles, so moving a right from one role to another
 * is a change to the matrix in `finance-permissions.ts` and nothing else.
 */
export enum FinanceAction {
  /** Units, currencies, categories, budget lines, periods — read. */
  VIEW_DICTIONARIES = 'VIEW_DICTIONARIES',

  MANAGE_UNITS = 'MANAGE_UNITS',
  MANAGE_CURRENCIES = 'MANAGE_CURRENCIES',
  /** Expense categories, budget lines and the mapping between them. */
  MANAGE_CLASSIFICATIONS = 'MANAGE_CLASSIFICATIONS',
  MANAGE_PERIODS = 'MANAGE_PERIODS',

  VIEW_CASHBOXES = 'VIEW_CASHBOXES',
  /**
   * Propose a cashbox and its opening balance, and amend the proposal while
   * it is pending (OD-11: the accountant).
   */
  MANAGE_CASHBOXES = 'MANAGE_CASHBOXES',
  /**
   * Approve a proposed cashbox and its opening balance together; the same
   * step activates it (OD-11: an independent FM or GM).
   */
  APPROVE_CASHBOX_OPENING = 'APPROVE_CASHBOX_OPENING',
  /**
   * Withdraw a proposal; deactivate or reactivate an approved cashbox
   * (OD-11: FM or GM, with a reason and obligation checks).
   */
  CHANGE_CASHBOX_STATUS = 'CHANGE_CASHBOX_STATUS',

  VIEW_AUDIT = 'VIEW_AUDIT',
  /** Individual payroll data, and audit entries marked sensitive. */
  VIEW_PAYROLL_SENSITIVE = 'VIEW_PAYROLL_SENSITIVE',

  /**
   * Grant and revoke finance roles. Which roles depends on the authority
   * held (OD-14): a Super Admin appoints General Managers only; a global
   * General Manager appoints FM, ACC and CSH only. See `grantableRoles`.
   */
  MANAGE_ROLE_ASSIGNMENTS = 'MANAGE_ROLE_ASSIGNMENTS',
}
