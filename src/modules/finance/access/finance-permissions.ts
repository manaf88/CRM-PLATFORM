import { FinanceAction } from '../enums/finance-action.enum';
import { FinanceRole } from '../enums/finance-role.enum';

/**
 * Who may do what. The brief's baseline (section 02), with only its "Y"
 * cells granted, reconciled with the Product Owner decisions of
 * 10 December 2026 (OD-11 settings, OD-14 role assignment).
 *
 * Role assignment is not in this table: what a person may grant depends on
 * the authority they hold, not on a role label (see `grantableRoles`).
 */
export const FINANCE_ROLE_ACTIONS: Record<FinanceRole, FinanceAction[]> = {
  [FinanceRole.CASHIER]: [FinanceAction.VIEW_CASHBOXES],

  [FinanceRole.ACCOUNTANT]: [
    FinanceAction.VIEW_CASHBOXES,
    // OD-11: proposes new cashboxes and their opening balance
    FinanceAction.MANAGE_CASHBOXES,
    FinanceAction.VIEW_AUDIT,
    // confirmed: individual payroll visibility for GM, FM and ACC
    FinanceAction.VIEW_PAYROLL_SENSITIVE,
  ],

  [FinanceRole.FINANCE_MANAGER]: [
    FinanceAction.VIEW_CASHBOXES,
    // OD-11: approves and activates a proposed cashbox (independently)
    FinanceAction.APPROVE_CASHBOX_OPENING,
    // OD-11: deactivates / reactivates an existing cashbox
    FinanceAction.CHANGE_CASHBOX_STATUS,
    FinanceAction.MANAGE_UNITS,
    FinanceAction.MANAGE_CURRENCIES,
    // OD-11: categories, budget lines and their mapping — FM only
    FinanceAction.MANAGE_CLASSIFICATIONS,
    FinanceAction.VIEW_AUDIT,
    FinanceAction.VIEW_PAYROLL_SENSITIVE,
  ],

  [FinanceRole.GENERAL_MANAGER]: [
    FinanceAction.VIEW_CASHBOXES,
    FinanceAction.APPROVE_CASHBOX_OPENING,
    FinanceAction.CHANGE_CASHBOX_STATUS,
    FinanceAction.MANAGE_UNITS,
    FinanceAction.MANAGE_CURRENCIES,
    // OD-11: financial periods are created by the GM only
    FinanceAction.MANAGE_PERIODS,
    FinanceAction.VIEW_AUDIT,
    FinanceAction.VIEW_PAYROLL_SENSITIVE,
  ],
};

/**
 * OD-14. What each authority may grant and revoke — checked on the target
 * role of every request, not on a broad flag:
 * - platform Super Admin: General Manager only, for every unit;
 * - a General Manager held for every unit: FM, ACC and CSH, for every unit
 *   or one.
 * A unit-scoped General Manager assignment (from before OD-14) carries no
 * role-assignment authority.
 */
export const SUPER_ADMIN_GRANTS: FinanceRole[] = [FinanceRole.GENERAL_MANAGER];

export const GENERAL_MANAGER_GRANTS: FinanceRole[] = [
  FinanceRole.FINANCE_MANAGER,
  FinanceRole.ACCOUNTANT,
  FinanceRole.CASHIER,
];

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
  FinanceAction.CHANGE_CASHBOX_STATUS,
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
  // CQ-39: their own switches, off until the modules exist
  cashFlow: false,
  overview: false,
} as const;
