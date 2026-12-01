import { FinanceAction } from '../enums/finance-action.enum';
import { FinanceRole } from '../enums/finance-role.enum';

/**
 * Who may do what — the brief's baseline (section 02), with only its "Y"
 * cells granted. Its "C" cells (conditional on a policy not yet signed) are
 * deliberately left out: they are added here, one line each, once approved.
 *
 * The settings rows are not in the brief's table; they are a proposal,
 * marked below, pending confirmation.
 */
export const FINANCE_ROLE_ACTIONS: Record<FinanceRole, FinanceAction[]> = {
  [FinanceRole.CASHIER]: [FinanceAction.VIEW_CASHBOXES],

  [FinanceRole.ACCOUNTANT]: [
    FinanceAction.VIEW_CASHBOXES,
    // proposal: the accountant sets up cashboxes and keeps the dictionaries
    FinanceAction.MANAGE_CASHBOXES,
    FinanceAction.MANAGE_CLASSIFICATIONS,
    FinanceAction.MANAGE_PERIODS,
    FinanceAction.VIEW_AUDIT,
    // confirmed: individual payroll visibility for GM, FM and ACC
    FinanceAction.VIEW_PAYROLL_SENSITIVE,
  ],

  [FinanceRole.FINANCE_MANAGER]: [
    FinanceAction.VIEW_CASHBOXES,
    // proposal: an opening balance is approved by management, not by the
    // person who entered it
    FinanceAction.APPROVE_CASHBOX_OPENING,
    FinanceAction.MANAGE_UNITS,
    FinanceAction.MANAGE_CURRENCIES,
    FinanceAction.VIEW_AUDIT,
    FinanceAction.VIEW_PAYROLL_SENSITIVE,
  ],

  [FinanceRole.GENERAL_MANAGER]: [
    FinanceAction.VIEW_CASHBOXES,
    FinanceAction.APPROVE_CASHBOX_OPENING,
    FinanceAction.MANAGE_UNITS,
    FinanceAction.MANAGE_CURRENCIES,
    FinanceAction.VIEW_AUDIT,
    FinanceAction.VIEW_PAYROLL_SENSITIVE,
    // proposal: the GM decides who holds finance roles
    FinanceAction.MANAGE_ROLE_ASSIGNMENTS,
  ],
};

/** What every staff account (EMP) may do without any finance role. */
export const EMPLOYEE_ACTIONS: FinanceAction[] = [
  FinanceAction.VIEW_DICTIONARIES,
];

/**
 * Actions limited to the financial units the role is held for. A role held
 * with no unit covers every unit. All other actions are agency-wide: holding
 * the role for any unit grants them.
 */
export const UNIT_SCOPED_ACTIONS: FinanceAction[] = [
  FinanceAction.VIEW_CASHBOXES,
  FinanceAction.MANAGE_CASHBOXES,
  FinanceAction.APPROVE_CASHBOX_OPENING,
];

/**
 * The one thing a platform Super Admin gets here: appointing the first
 * finance people. Nothing else in finance follows from a platform role.
 */
export const SUPER_ADMIN_ACTIONS: FinanceAction[] = [
  FinanceAction.MANAGE_ROLE_ASSIGNMENTS,
];

/**
 * Parts of the module that exist in the API but must stay switched off until
 * their policy is signed (brief section 15). The frontend reads these from
 * `GET /api/finance/permissions/me` to hide or disable screens.
 */
export const FINANCE_FEATURES = {
  settings: true,
  cashboxes: true,
  expenseRequests: false,
  approvals: false,
  payments: false,
  income: false,
  exchangeRates: false,
  advances: false,
  cashMovements: false,
  reconciliation: false,
  payroll: false,
  reports: false,
  periodClosing: false,
} as const;
