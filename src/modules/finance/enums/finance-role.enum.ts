/**
 * Finance jobs. They are agency-wide and separate from a person's role on a
 * client: being Account Manager on a client gives nothing here, and neither
 * does being a platform admin.
 *
 * EMP (an employee filing their own requests) is not a stored role: every
 * staff account is one.
 */
export enum FinanceRole {
  /** CSH — pays approved requests and records receipts from the cashboxes. */
  CASHIER = 'CASHIER',
  /** ACC — reviews and classifies, enters FX rates, runs payroll payments. */
  ACCOUNTANT = 'ACCOUNTANT',
  /** FM — finance management. */
  FINANCE_MANAGER = 'FINANCE_MANAGER',
  /** GM — general management. */
  GENERAL_MANAGER = 'GENERAL_MANAGER',
}
