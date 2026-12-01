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
  /** Create cashboxes, edit their details, propose the opening balance. */
  MANAGE_CASHBOXES = 'MANAGE_CASHBOXES',
  APPROVE_CASHBOX_OPENING = 'APPROVE_CASHBOX_OPENING',

  VIEW_AUDIT = 'VIEW_AUDIT',
  /** Individual payroll data, and audit entries marked sensitive. */
  VIEW_PAYROLL_SENSITIVE = 'VIEW_PAYROLL_SENSITIVE',

  MANAGE_ROLE_ASSIGNMENTS = 'MANAGE_ROLE_ASSIGNMENTS',
}
